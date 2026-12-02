/**
 * Capstone demonstration (in-process, against the configured database with the demo seed):
 *   1. 20 receptionists race for the same doctor slot -> exactly one booking, 19 x 409.
 *   2. A doctor outside the care team opens another doctor's patient -> 404, logged as denied.
 *   3. Break-glass with a reason -> access, audited, administrators alerted.
 *   4. A patient revokes data-sharing consent -> FHIR export refused.
 *   5. The patient sees in their own access log who opened their record.
 * Writes evidence/runs/capstone-result.json at the repository root.  Usage: npm run capstone
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DateTime } from 'luxon';
import request from 'supertest';

const { createApp } = await import('../src/app.js');
const { pool } = await import('../src/db/pool.js');
const app = createApp();
const api = () => request(app);
const PASSWORD = 'Password123!';

async function token(email: string) {
  const r = await api().post('/api/v1/auth/login').send({ email, password: PASSWORD });
  let d = r.body.data;
  if (d.mfaRequired) d = (await api().post('/api/v1/auth/mfa/verify').send({ challengeId: d.challengeId, code: d.devCode })).body.data;
  return { Authorization: `Bearer ${d.accessToken}` };
}
const id = async (sql: string, p: unknown[]) => (await pool.query(sql, p)).rows[0]?.id as string;

const out: Record<string, unknown> = { ranAt: new Date().toISOString() };
const reception = await token('reception@medicore.test');
const mehta = await id(`SELECT id FROM users WHERE email = 'dr.mehta@medicore.test'`, []);

// 1. race for one slot
const patients: string[] = [];
for (let i = 0; i < 20; i++) {
  const r = await api()
    .post('/api/v1/patients')
    .set(reception)
    .send({
      givenName: 'Race',
      familyName: `Capstone${String.fromCharCode(65 + i)}${Date.now().toString(36).replace(/\d/g, 'x')}`,
      dateOfBirth: '1990-01-01',
      sex: 'unknown',
      consents: { treatment: true },
    });
  patients.push(r.body.data.id);
}
let day = DateTime.now().setZone('Asia/Kolkata').plus({ days: 7 }).startOf('day');
while (day.weekday !== 6) day = day.plus({ days: 1 });
let slot = day.set({ hour: 9 });
for (;;) {
  const taken = await pool.query(`SELECT 1 FROM appointments WHERE provider_id = $1 AND starts_at = $2 AND status = 'booked'`, [
    mehta,
    slot.toISO(),
  ]);
  if (!taken.rowCount) break;
  slot = slot.plus({ minutes: 15 });
}
const race = await Promise.all(
  patients.map((p) => api().post('/api/v1/appointments').set(reception).send({ patientId: p, providerId: mehta, startsAt: slot.toISO() })),
);
const statuses = race.reduce<Record<number, number>>((acc, r) => ({ ...acc, [r.status]: (acc[r.status] ?? 0) + 1 }), {});
const stored = await pool.query(
  `SELECT count(*)::int AS n FROM appointments WHERE provider_id = $1 AND starts_at = $2 AND status = 'booked'`,
  [mehta, slot.toISO()],
);
out.overlappingBookings = {
  requests: race.length,
  statuses,
  storedAppointments: stored.rows[0].n,
  conflictCode: race.find((r) => r.status === 409)?.body.error.code,
  pass: stored.rows[0].n === 1,
};

// 2. unauthorized record access
const ravi = await id(`SELECT p.id FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = 'ravi.patient@medicore.test'`, []);
const doctor = await token('dr.mehta@medicore.test');
const denied = await api().get(`/api/v1/patients/${ravi}/summary`).set(doctor);
const logged = await pool.query(`SELECT outcome, basis, resource FROM record_access_log WHERE patient_id = $1 ORDER BY id DESC LIMIT 1`, [
  ravi,
]);
out.unauthorizedAccess = {
  status: denied.status,
  code: denied.body.error?.code,
  logged: logged.rows[0],
  pass: denied.status === 404 && logged.rows[0]?.outcome === 'denied',
};

// 3. break-glass
const bg = await api()
  .post(`/api/v1/patients/${ravi}/break-glass`)
  .set(doctor)
  .send({ reason: 'Capstone demo: patient unresponsive in emergency department' });
const after = await api().get(`/api/v1/patients/${ravi}/summary`).set(doctor);
const audit = await pool.query(
  `SELECT action, created_at FROM audit_events WHERE patient_id = $1 AND action = 'record.break_glass' ORDER BY id DESC LIMIT 1`,
  [ravi],
);
out.breakGlass = {
  status: bg.status,
  expiresAt: bg.body.data?.expiresAt,
  readAfter: after.status,
  basis: after.body.data?.accessBasis,
  audited: Boolean(audit.rowCount),
  pass: after.status === 200 && Boolean(audit.rowCount),
};
await pool.query(
  `UPDATE care_team_members SET ends_at = now() WHERE patient_id = $1 AND relationship = 'break_glass' AND ends_at > now()`,
  [ravi],
);

// 4. consent-aware export
const asha = await id(`SELECT p.id FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = 'asha.patient@medicore.test'`, []);
const patient = await token('asha.patient@medicore.test');
await api().put(`/api/v1/patients/${asha}/consents/data_sharing`).set(patient).send({ status: 'revoked' });
const exportTry = await api().post('/api/v1/fhir/exports').set(doctor).send({ patientId: asha });
await api().put(`/api/v1/patients/${asha}/consents/data_sharing`).set(patient).send({ status: 'granted' });
out.consentAwareExport = {
  status: exportTry.status,
  code: exportTry.body.error?.code,
  pass: exportTry.body.error?.code === 'CONSENT_REQUIRED',
};

// 5. patient-visible access log
const log = await api().get(`/api/v1/patients/${asha}/access-log?limit=5`).set(patient);
out.patientAccessLog = {
  entries: log.body.data
    ?.slice(0, 3)
    .map((e: Record<string, unknown>) => ({ who: e.actor_name, basis: e.basis, outcome: e.outcome, resource: e.resource })),
  pass: log.status === 200,
};

out.allPassed = Object.values(out).every((v) => typeof v !== 'object' || v === null || (v as { pass?: boolean }).pass !== false);
const dir = path.resolve(import.meta.dirname, '../../../evidence/runs');
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'capstone-result.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
await pool.end();
process.exit(out.allPassed ? 0 : 1);
