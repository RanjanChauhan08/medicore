/** Reports (via the real analytics service), notifications and background-job recovery, admin endpoints. */
import { describe, expect, it, vi } from 'vitest';
import { DateTime } from 'luxon';
import { pool } from '../../src/db/pool.js';
import { ADMIN, api, ASHA, bearer, DR_MEHTA, drainOutbox, RECEPTION, reauth } from '../helpers.js';

const period = () => `from=${DateTime.now().minus({ days: 31 }).toISODate()}&to=${DateTime.now().toISODate()}`;

describe('reports', () => {
  it('utilisation, wait times, lab turnaround and population for administrators', async () => {
    const auth = await bearer(ADMIN);
    const util = await api().get(`/api/v1/reports/utilization?${period()}`).set(auth);
    expect(util.status).toBe(200);
    const mehta = util.body.data.providers.find((p: { providerName: string }) => p.providerName === 'Dr Arjun Mehta');
    expect(mehta.utilization).toBeGreaterThan(0);
    expect(mehta.utilization).toBeLessThanOrEqual(1);
    expect(util.body.data.disclaimer).toMatch(/Not for diagnosis/);
    const wait = await api().get(`/api/v1/reports/wait-times?${period()}`).set(auth);
    expect(wait.body.data.overall.visits).toBeGreaterThan(10);
    const tat = await api().get(`/api/v1/reports/lab-turnaround?${period()}`).set(auth);
    expect(tat.body.data.tests.length).toBeGreaterThan(2);
    const pop = await api().get('/api/v1/reports/population').set(auth);
    expect(pop.body.data.patients).toBeGreaterThan(60);
    expect(JSON.stringify(pop.body.data)).not.toMatch(/Kapoor|MRN1/); // no identifiers in reports
  });

  it('validates the period and is limited to administrators', async () => {
    const auth = await bearer(ADMIN);
    expect((await api().get('/api/v1/reports/utilization?from=2026-12-01&to=2026-01-01').set(auth)).status).toBe(400);
    expect((await api().get('/api/v1/reports/utilization?from=2020-01-01&to=2026-01-01').set(auth)).status).toBe(400);
    expect(
      (
        await api()
          .get(`/api/v1/reports/utilization?${period()}`)
          .set(await bearer(DR_MEHTA))
      ).status,
    ).toBe(403);
  });

  it('returns 503 with a safe message when the analytics service is down', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
    const res = await api()
      .get(`/api/v1/reports/utilization?${period()}`)
      .set(await bearer(ADMIN));
    spy.mockRestore();
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('ANALYTICS_UNAVAILABLE');
  });
});

describe('notifications and jobs', () => {
  it('a notification is sent once even if the job runs twice', async () => {
    const { sendNotification } = await import('../../src/jobs/processors.js');
    const { queueNotification } = await import('../../src/lib/notify.js');
    const asha = (await pool.query(`SELECT id FROM users WHERE email = $1`, [ASHA])).rows[0].id;
    const k = `dedupe-${Date.now()}`;
    const id = await queueNotification(pool, { userId: asha, channel: 'email', template: 'test', subject: 'S', body: 'B', dedupeKey: k });
    expect(
      await queueNotification(pool, { userId: asha, channel: 'email', template: 'test', subject: 'S', body: 'B', dedupeKey: k }),
    ).toBeNull();
    expect(await sendNotification(id!, 1)).toEqual({ sent: true });
    expect(await sendNotification(id!, 2)).toEqual({ skipped: true });
  });

  it('INCIDENT DRILL (delayed notifications): stuck messages are reported, a failed job can be retried', async () => {
    const asha = (await pool.query(`SELECT id FROM users WHERE email = $1`, [ASHA])).rows[0].id;
    const { rows } = await pool.query(
      `INSERT INTO notifications (user_id, channel, template, subject, body, dedupe_key, created_at) VALUES ($1, 'email', 'test.delayed', 'S', 'B', $2, now() - interval '20 minutes') RETURNING id`,
      [asha, `delayed-${Date.now()}`],
    );
    const report = await api()
      .get('/api/v1/admin/notifications')
      .set(await bearer(ADMIN));
    expect(report.body.data.delayed.some((n: { id: string }) => n.id === rows[0].id)).toBe(true);
    await pool.query(
      `INSERT INTO failed_jobs (queue, job_id, job_name, data, error, attempts) VALUES ('notifications', $1, 'send', $2, 'SMTP timeout (simulated)', 5)`,
      [`notify-${rows[0].id}`, JSON.stringify({ notificationId: rows[0].id })],
    );
    const failed = await api()
      .get('/api/v1/admin/jobs/failed')
      .set(await bearer(ADMIN));
    const job = failed.body.data.find((j: { job_id: string }) => j.job_id === `notify-${rows[0].id}`);
    expect(job).toBeTruthy();
    const retry = await api()
      .post(`/api/v1/admin/jobs/failed/${job.id}/retry`)
      .set(await bearer(ADMIN));
    expect(retry.status).toBe(200);
    const status = (await pool.query('SELECT status FROM notifications WHERE id = $1', [rows[0].id])).rows[0].status;
    expect(['sent', 'queued']).toContain(status);
  });

  it('appointment reminders are queued once per appointment', async () => {
    const { queueReminders } = await import('../../src/modules/appointments/service.js');
    const p = (await pool.query(`SELECT id FROM patients WHERE given_name = 'Asha'`)).rows[0].id;
    const appt = (await pool.query(`SELECT id FROM appointments WHERE patient_id = $1 LIMIT 1`, [p])).rows[0].id;
    await pool.query(
      `UPDATE appointments SET status = 'booked', starts_at = now() + interval '24 hours', ends_at = now() + interval '24 hours 15 minutes' WHERE id = $1`,
      [appt],
    );
    await queueReminders();
    await queueReminders();
    await drainOutbox();
    const n = await pool.query(`SELECT count(*)::int AS n FROM notifications WHERE dedupe_key = $1`, [`appointment-reminder:${appt}`]);
    expect(n.rows[0].n).toBe(1);
    await pool.query(
      `UPDATE appointments SET status = 'completed', starts_at = now() - interval '40 days', ends_at = now() - interval '40 days' + interval '15 minutes' WHERE id = $1`,
      [appt],
    );
  });
});

describe('administration', () => {
  it('creates staff (MFA on, temporary password shown once) and searches the audit trail', async () => {
    await reauth(ADMIN);
    const res = await api()
      .post('/api/v1/admin/users')
      .set(await bearer(ADMIN))
      .send({ email: `nurse.${Date.now()}@medicore.test`, name: 'New Nurse', role: 'nurse' });
    expect(res.status).toBe(201);
    expect(res.body.data.temporaryPassword).toMatch(/^Tmp-/);
    const patientRole = await api()
      .post('/api/v1/admin/users')
      .set(await bearer(ADMIN))
      .send({ email: 'x@medicore.test', name: 'X', role: 'patient' });
    expect(patientRole.status).toBe(400);
    const audit = await api()
      .get('/api/v1/admin/audit?action=user.&limit=5')
      .set(await bearer(ADMIN));
    expect(audit.body.data[0].action).toMatch(/^user\./);
    expect(
      (
        await api()
          .get('/api/v1/admin/audit')
          .set(await bearer(RECEPTION))
      ).status,
    ).toBe(403);
    expect(
      (
        await api()
          .get('/api/v1/admin/permissions')
          .set(await bearer(ADMIN))
      ).body.data.roles,
    ).toHaveLength(7);
  });

  it('manages departments and working hours, rejecting overlaps', async () => {
    await reauth(ADMIN);
    const dep = await api()
      .post('/api/v1/departments')
      .set(await bearer(ADMIN))
      .send({
        code: `D${Date.now().toString(36).toUpperCase().replace(/\d/g, 'X').slice(-6)}`,
        name: `Dermatology ${Date.now()}`,
        timezone: 'Asia/Kolkata',
      });
    expect(dep.status).toBe(201);
    expect(
      (
        await api()
          .post('/api/v1/departments')
          .set(await bearer(ADMIN))
          .send({ code: 'BAD1', name: 'x', timezone: 'Mars/Base' })
      ).status,
    ).toBe(400);
    const evans = (await pool.query(`SELECT id FROM users WHERE email = 'dr.evans@medicore.test'`)).rows[0].id;
    const tele = (await pool.query(`SELECT id FROM departments WHERE code = 'TELE'`)).rows[0].id;
    const overlap = await api()
      .put(`/api/v1/providers/${evans}/schedule`)
      .set(await bearer(ADMIN))
      .send({
        departmentId: tele,
        timezone: 'Europe/London',
        rules: [
          { weekday: 1, startTime: '09:00', endTime: '12:00', slotMinutes: 20 },
          { weekday: 1, startTime: '11:00', endTime: '13:00', slotMinutes: 20 },
        ],
      });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.code).toBe('SCHEDULE_OVERLAP');
    const block = await api()
      .post(`/api/v1/providers/${evans}/blocks`)
      .set(await bearer(ADMIN))
      .send({
        startsAt: DateTime.now().plus({ days: 60 }).toISO(),
        endsAt: DateTime.now().plus({ days: 61 }).toISO(),
        reason: 'Annual leave',
      });
    expect(block.status).toBe(201);
  });
});
