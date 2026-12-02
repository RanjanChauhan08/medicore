import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { FHIR_PORT } from './env.js';

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = 'Password123!';

export const RECEPTION = 'reception@medicore.test';
export const DR_MEHTA = 'dr.mehta@medicore.test';
export const DR_RAO = 'dr.rao@medicore.test';
export const DR_EVANS = 'dr.evans@medicore.test';
export const NURSE = 'nurse.thomas@medicore.test';
export const NURSE_DAS = 'nurse.das@medicore.test';
export const LAB = 'lab@medicore.test';
export const BILLING = 'billing@medicore.test';
export const ADMIN = 'admin@medicore.test';
export const ASHA = 'asha.patient@medicore.test';
export const RAVI = 'ravi.patient@medicore.test';
export const MEERA = 'meera.patient@medicore.test';

const tokens = new Map<string, string>();

/** Signs in (completing the simulated MFA step for staff) and caches the access token per file. */
export async function tokenFor(email: string, fresh = false): Promise<string> {
  const cached = tokens.get(email);
  if (cached && !fresh) return cached;
  const res = await api().post('/api/v1/auth/login').send({ email, password: PASSWORD });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`);
  let data = res.body.data;
  if (data.mfaRequired) {
    const verify = await api().post('/api/v1/auth/mfa/verify').send({ challengeId: data.challengeId, code: data.devCode });
    if (verify.status !== 200) throw new Error(`mfa failed for ${email}: ${JSON.stringify(verify.body)}`);
    data = verify.body.data;
  }
  tokens.set(email, data.accessToken);
  return data.accessToken;
}

export const bearer = async (email: string) => ({ Authorization: `Bearer ${await tokenFor(email)}` });
export const key = () => `test-${randomUUID()}`;

export async function userId(email: string) {
  return (await pool.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [email])).rows[0]!.id;
}

export async function patientOf(email: string) {
  return (
    await pool.query<{ id: string; mrn: string }>(
      'SELECT p.id, p.mrn FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = $1',
      [email],
    )
  ).rows[0]!;
}

export async function reauth(email: string) {
  const res = await api()
    .post('/api/v1/auth/reauth')
    .set(await bearer(email))
    .send({ password: PASSWORD });
  if (res.status !== 200) throw new Error(`reauth failed: ${JSON.stringify(res.body)}`);
}

/** A new synthetic patient (registered through the API, so it gets the normal consents). */
export async function newPatient(consents: Record<string, boolean> = { treatment: true, data_sharing: true, communications: true }) {
  const res = await api()
    .post('/api/v1/patients')
    .set(await bearer(RECEPTION))
    .send({
      givenName: 'Test',
      familyName: `Test${[...randomUUID().replace(/-/g, '').slice(0, 10)].map((c) => String.fromCharCode(97 + (parseInt(c, 16) % 26))).join('')}`,
      dateOfBirth: '1990-05-05',
      sex: 'female',
      phone: '+919876500000',
      email: `t-${randomUUID().slice(0, 8)}@example.test`,
      consents,
    });
  if (res.status !== 201) throw new Error(`register failed: ${JSON.stringify(res.body)}`);
  return res.body.data as { id: string; mrn: string };
}

const usedDates = new Set<string>();

/**
 * A future date (in `zone`) on the given ISO weekday with no live appointments at all, never handed out
 * twice in this test file. Tests book on their own empty day, so they cannot collide with each other.
 */
export async function freeDate(weekday: number, zone = 'Asia/Kolkata', reserve = true): Promise<string> {
  let d = DateTime.now().setZone(zone).startOf('day').plus({ days: 2 });
  for (let i = 0; i < 86; i++, d = d.plus({ days: 1 })) {
    const iso = d.toISODate()!;
    if (d.weekday !== weekday || usedDates.has(iso)) continue;
    const { rowCount } = await pool.query(
      `SELECT 1 FROM appointments WHERE status IN ('booked', 'checked_in', 'in_progress') AND (starts_at AT TIME ZONE $2)::date = $1::date LIMIT 1`,
      [iso, zone],
    );
    if (rowCount) continue;
    if (reserve) usedDates.add(iso);
    return iso;
  }
  throw new Error(`no free weekday ${weekday} left in the booking horizon`);
}

/** Wall-clock time on a date in a zone, as an ISO instant with offset. */
export const at = (date: string, time: string, zone = 'Asia/Kolkata') => DateTime.fromISO(`${date}T${time}`, { zone }).toISO()!;

/** Books an appointment as reception; returns the appointment. */
export async function book(patientId: string, startsAt: string, providerEmail = DR_MEHTA) {
  const res = await api()
    .post('/api/v1/appointments')
    .set(await bearer(RECEPTION))
    .send({ patientId, providerId: await userId(providerEmail), startsAt });
  return res;
}

/**
 * Moves an appointment to "now" so it can be checked in and treated in a test. Each one gets its own
 * one-minute window right after the doctor's latest current appointment, so they never overlap.
 */
export async function makeCurrent(appointmentId: string) {
  await pool.query(
    `WITH a AS (SELECT provider_id, patient_id FROM appointments WHERE id = $1),
          s AS (SELECT greatest(now() - interval '30 seconds',
                   coalesce((SELECT max(x.ends_at) FROM appointments x, a WHERE x.id <> $1 AND x.status IN ('booked', 'checked_in', 'in_progress')
                              AND (x.provider_id = a.provider_id OR x.patient_id = a.patient_id)
                              AND x.ends_at BETWEEN now() - interval '2 hours' AND now() + interval '90 minutes'), now() - interval '30 seconds')) AS t)
     UPDATE appointments SET starts_at = s.t + interval '1 second', ends_at = s.t + interval '61 seconds' FROM s WHERE id = $1`,
    [appointmentId],
  );
}

/** Runs everything in the outbox now, in-process (what the worker does), and returns how many ran. */
export async function drainOutbox() {
  const { runInlineJob } = await import('../src/jobs/inline.js');
  const { queueFor } = await import('../src/jobs/queues.js');
  let total = 0;
  for (let round = 0; round < 10; round++) {
    const { rows } = await pool.query<{ id: number; type: string; payload: Record<string, unknown> }>(
      `UPDATE outbox_events SET dispatched_at = now() WHERE dispatched_at IS NULL RETURNING id, type, payload`,
    );
    if (!rows.length) break;
    for (const r of rows.sort((a, b) => a.id - b.id)) {
      await runInlineJob(queueFor(r.type), r.type === 'notify' ? 'send' : r.type, r.payload).catch(() => undefined);
      total++;
    }
  }
  return total;
}

export const fhirMock = (path: string, body?: unknown) =>
  fetch(`http://127.0.0.1:${FHIR_PORT}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => r.json());

/** Full clinical setup: a patient with a checked-in appointment with Dr Mehta and a started encounter. */
export async function startedEncounter(consents?: Record<string, boolean>) {
  const p = await newPatient(consents);
  const appt = await book(p.id, at(await freeDate(4, 'Asia/Kolkata', false), '15:00')); // moved to "now" straight away
  if (appt.status !== 201) throw new Error(`booking failed ${JSON.stringify(appt.body)}`);
  await makeCurrent(appt.body.data.id);
  const ci = await api()
    .post(`/api/v1/appointments/${appt.body.data.id}/check-in`)
    .set(await bearer(RECEPTION));
  if (ci.status !== 200) throw new Error(`check-in failed ${JSON.stringify(ci.body)}`);
  const enc = await api()
    .post(`/api/v1/appointments/${appt.body.data.id}/encounter`)
    .set(await bearer(DR_MEHTA))
    .send({});
  return { patient: p, appointmentId: appt.body.data.id as string, encounter: enc };
}
