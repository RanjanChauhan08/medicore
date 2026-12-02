import type { Db } from '../db/pool.js';
import { emit } from './outbox.js';

export interface NotificationRequest {
  userId?: string | null;
  patientId?: string | null;
  channel: 'email' | 'sms';
  template: string;
  subject: string;
  body: string;
  dedupeKey: string;
}

/**
 * Queues an email or SMS. dedupe_key makes this idempotent: a retried job or replayed event that asks
 * for the same notification again gets the existing one instead of a second message. Messages to
 * patients are checked against their "communications" consent when they are sent, not only now.
 * Bodies never contain clinical details: they tell the patient to sign in to the portal.
 */
export async function queueNotification(db: Db, n: NotificationRequest) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO notifications (user_id, patient_id, channel, template, subject, body, dedupe_key) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
    [n.userId ?? null, n.patientId ?? null, n.channel, n.template, n.subject, n.body, n.dedupeKey],
  );
  if (rows[0]) await emit(db, 'notify', { notificationId: rows[0].id });
  return rows[0]?.id ?? null;
}
