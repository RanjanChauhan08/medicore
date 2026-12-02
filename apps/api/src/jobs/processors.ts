import { UnrecoverableError } from 'bullmq';
import { pool } from '../db/pool.js';
import { sendEmail, sendSms } from '../lib/channels.js';
import { hasConsent } from '../lib/consent.js';
import { notificationLag } from '../lib/metrics.js';
import { queueNotification } from '../lib/notify.js';
import { expireWaitlistOffers, notifyAppointment, offerFreedSlot, queueReminders } from '../modules/appointments/service.js';
import { runExport, runImport } from '../modules/fhir/service.js';

/**
 * Sends one notification. Idempotent: a row already sent (or suppressed) is skipped, so a retried job or
 * a duplicate dispatch never messages anyone twice. Patient messages respect the "communications"
 * consent at the moment of sending (consent can change after the message was queued).
 */
export async function sendNotification(notificationId: string, attempt: number) {
  const { rows } = await pool.query<{
    id: string;
    channel: 'email' | 'sms';
    subject: string;
    body: string;
    status: string;
    template: string;
    patient_id: string | null;
    created_at: Date;
    user_email: string | null;
    user_phone: string | null;
    patient_email: string | null;
    patient_phone: string | null;
  }>(
    `SELECT n.id, n.channel, n.subject, n.body, n.status, n.template, n.patient_id, n.created_at, u.email AS user_email, u.phone AS user_phone,
            p.email AS patient_email, p.phone AS patient_phone
       FROM notifications n LEFT JOIN users u ON u.id = n.user_id LEFT JOIN patients p ON p.id = n.patient_id WHERE n.id = $1`,
    [notificationId],
  );
  const n = rows[0];
  if (!n) throw new UnrecoverableError('notification not found');
  if (n.status === 'sent' || n.status === 'suppressed') return { skipped: true };
  // Security codes always go out; everything else to a patient needs their communications consent.
  if (n.patient_id && !n.template.startsWith('mfa.') && !(await hasConsent(pool, n.patient_id, 'communications'))) {
    await pool.query(
      `UPDATE notifications SET status = 'suppressed', last_error = 'no communications consent' WHERE id = $1 AND status = 'queued'`,
      [n.id],
    );
    return { suppressed: true };
  }
  const to = n.patient_email ?? n.user_email;
  const phone = n.patient_phone ?? n.user_phone;
  try {
    if (n.channel === 'email' && !to) throw new UnrecoverableError('recipient has no email address');
    const message = { to: to ?? '', phone, subject: n.subject, body: n.body };
    const providerId = n.channel === 'email' ? await sendEmail(message) : await sendSms(message);
    await pool.query(
      `UPDATE notifications SET status = 'sent', attempts = $2, provider_message_id = $3, sent_at = now(), last_error = NULL WHERE id = $1 AND status <> 'sent'`,
      [n.id, attempt, providerId],
    );
    notificationLag.observe((Date.now() - new Date(n.created_at).getTime()) / 1000);
    return { sent: true };
  } catch (err) {
    await pool.query('UPDATE notifications SET attempts = $2, last_error = $3 WHERE id = $1', [
      n.id,
      attempt,
      (err as Error).message.slice(0, 300),
    ]);
    throw err;
  }
}

export async function markNotificationFailed(notificationId: string) {
  await pool.query(`UPDATE notifications SET status = 'failed' WHERE id = $1 AND status = 'queued'`, [notificationId]);
}

async function notifyLabResult(data: { labOrderId: string; flag: string; amended?: boolean }) {
  const { rows } = await pool.query<{ ordered_by: string; test_name: string; accession_number: string; result_id: string }>(
    `SELECT lo.ordered_by, t.name AS test_name, lo.accession_number, lr.id AS result_id FROM lab_orders lo JOIN lab_tests t ON t.code = lo.test_code
       JOIN lab_results lr ON lr.lab_order_id = lo.id AND lr.is_current WHERE lo.id = $1`,
    [data.labOrderId],
  );
  const o = rows[0];
  if (!o) return { skipped: true };
  const critical = data.flag.startsWith('critical');
  await queueNotification(pool, {
    userId: o.ordered_by,
    channel: critical ? 'sms' : 'email',
    template: critical ? 'lab.critical' : 'lab.resulted',
    subject: `${critical ? 'CRITICAL ' : ''}${data.amended ? 'Amended ' : ''}lab result ready: ${o.test_name}`,
    body: `A ${data.amended ? 'corrected ' : ''}result for specimen ${o.accession_number} is ready for your review in MediCore.`,
    dedupeKey: `lab-resulted:${o.result_id}`,
  });
  return { queued: true };
}

/** Domain events from the outbox. Each handler is safe to run more than once. */
export async function processEvent(type: string, data: Record<string, unknown>, attempt = 1, maxAttempts = 5) {
  switch (type) {
    case 'appointment.booked':
      return notifyAppointment(String(data.appointmentId), 'booked');
    case 'appointment.cancelled': {
      if (data.appointmentId) {
        const { rows } = await pool.query<{ status: string }>('SELECT status FROM appointments WHERE id = $1', [data.appointmentId]);
        if (rows[0]?.status === 'cancelled') await notifyAppointment(String(data.appointmentId), 'cancelled');
      }
      return offerFreedSlot(data as never);
    }
    case 'lab.resulted':
      return notifyLabResult(data as never);
    case 'fhir.export':
      return runExport(String(data.exchangeId), attempt, maxAttempts);
    case 'fhir.import':
      return runImport(String(data.exchangeId), attempt, maxAttempts);
    default:
      return { ignored: type };
  }
}

export async function runMaintenance(name: string) {
  if (name === 'expire-offers') return { expired: await expireWaitlistOffers() };
  if (name === 'reminders') return { reminders: await queueReminders() };
  return null;
}
