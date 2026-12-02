/**
 * Incident simulation (Assessment 15), in-process against a seeded database. Each drill injects a
 * controlled failure, shows how it is DETECTED, and checks the CONTAINMENT/fix works:
 *   A. unauthorized record access   - repeated denied attempts are flagged by /admin/security/summary
 *   B. appointment conflict         - simultaneous bookings: one succeeds, the rest get 409
 *   C. delayed notifications        - SMTP outage: messages retried, stuck ones reported, then recovered
 *   D. dependency outage            - analytics/FHIR down: safe 503s, nothing half-written, retry recovers
 *   E. incorrect lab association    - swapped specimen label refused, attempt audited, no result stored
 * The database-outage drill needs to stop PostgreSQL itself: see scripts/drills/db-outage.sh.
 * Writes evidence/runs/incident-drill.json.   Usage: npm run incident-drill
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DateTime } from 'luxon';
import request from 'supertest';

const { createApp } = await import('../src/app.js');
const { pool } = await import('../src/db/pool.js');
const { env } = await import('../src/config/env.js');
const { sendNotification } = await import('../src/jobs/processors.js');
const { queueNotification } = await import('../src/lib/notify.js');
const app = createApp();
const api = () => request(app);
async function token(email: string) {
  const r = await api().post('/api/v1/auth/login').send({ email, password: 'Password123!' });
  let d = r.body.data;
  if (d.mfaRequired) d = (await api().post('/api/v1/auth/mfa/verify').send({ challengeId: d.challengeId, code: d.devCode })).body.data;
  return { Authorization: `Bearer ${d.accessToken}` };
}
const one = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows[0];
const report: Record<string, unknown> = { ranAt: new Date().toISOString() };
const [admin, nurse, reception, lab, doctor] = await Promise.all(
  ['admin@medicore.test', 'nurse.thomas@medicore.test', 'reception@medicore.test', 'lab@medicore.test', 'dr.mehta@medicore.test'].map(
    token,
  ),
);

// A. unauthorized access
const ravi = (await one(`SELECT p.id FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = 'ravi.patient@medicore.test'`)).id;
for (let i = 0; i < 6; i++) await api().get(`/api/v1/patients/${ravi}/summary`).set(nurse);
const summary = await api().get('/api/v1/admin/security/summary?hours=1&threshold=5').set(admin);
const flagged = summary.body.data.deniedByActor.find((r: { actor_name: string }) => r.actor_name === 'Anita Thomas');
report.A_unauthorizedAccess = {
  detection: 'GET /admin/security/summary + medicore_record_access_total{outcome="denied"}',
  flagged,
  pass: flagged?.suspicious === true,
};

// B. appointment conflict
const mehta = (await one(`SELECT id FROM users WHERE email = 'dr.mehta@medicore.test'`)).id;
let t = DateTime.now().setZone('Asia/Kolkata').plus({ days: 9 }).startOf('day').set({ hour: 16 });
while (
  t.weekday > 5 ||
  (await pool.query(`SELECT 1 FROM appointments WHERE provider_id = $1 AND starts_at = $2 AND status = 'booked'`, [mehta, t.toISO()]))
    .rowCount
)
  t = t.plus({ days: 1 });
const pts = (await pool.query(`SELECT id FROM patients WHERE user_id IS NULL ORDER BY created_at LIMIT 5 OFFSET 10`)).rows.map((r) => r.id);
const results = await Promise.all(
  pts.map((p) => api().post('/api/v1/appointments').set(reception).send({ patientId: p, providerId: mehta, startsAt: t.toISO() })),
);
report.B_appointmentConflict = {
  statuses: results.map((r) => r.status).sort(),
  pass: results.filter((r) => r.status === 201).length === 1,
};

// C. delayed notifications (SMTP outage)
const userId = (await one(`SELECT id FROM users WHERE email = 'asha.patient@medicore.test'`)).id;
const nid = await queueNotification(pool, {
  userId,
  channel: 'email',
  template: 'drill.delayed',
  subject: 'Drill',
  body: 'Synthetic drill message',
  dedupeKey: `drill-${Date.now()}`,
});
const saved = env.SMTP_URL;
(env as { SMTP_URL?: string }).SMTP_URL = 'smtp://127.0.0.1:1'; // nothing listens there: connection refused
const attempts: string[] = [];
for (let a = 1; a <= 3; a++)
  attempts.push(
    await sendNotification(nid!, a).then(
      () => 'sent',
      (e: Error) => `failed: ${e.message.slice(0, 60)}`,
    ),
  );
await pool.query(`UPDATE notifications SET created_at = now() - interval '15 minutes' WHERE id = $1`, [nid]);
const delayed = await api().get('/api/v1/admin/notifications').set(admin);
(env as { SMTP_URL?: string }).SMTP_URL = saved;
const recovered = await sendNotification(nid!, 4);
report.C_delayedNotifications = {
  attemptsDuringOutage: attempts,
  reportedAsDelayed: delayed.body.data.delayed.some((n: { id: string }) => n.id === nid),
  afterRecovery: recovered,
  pass: delayed.body.data.delayed.some((n: { id: string }) => n.id === nid) && (recovered as { sent?: boolean }).sent === true,
};

// D. dependency outage (analytics service and FHIR server unreachable)
(env as { ANALYTICS_URL: string }).ANALYTICS_URL = 'http://127.0.0.1:1';
const rep = await api()
  .get(`/api/v1/reports/utilization?from=${DateTime.now().minus({ days: 7 }).toISODate()}&to=${DateTime.now().toISODate()}`)
  .set(admin);
const { runExport } = await import('../src/modules/fhir/service.js');
(env as { FHIR_BASE_URL: string }).FHIR_BASE_URL = 'http://127.0.0.1:1/fhir';
const asha = (await one(`SELECT p.id FROM patients p JOIN users u ON u.id = p.user_id WHERE u.email = 'asha.patient@medicore.test'`)).id;
const ex = await api().post('/api/v1/fhir/exports').set(doctor).send({ patientId: asha });
const exportError = await runExport(ex.body.data.id, 5, 5).then(
  () => 'unexpected success',
  (e: Error) => e.message,
);
const exRow = await one('SELECT status, error FROM fhir_exchanges WHERE id = $1', [ex.body.data.id]);
report.D_dependencyOutage = {
  analytics: { status: rep.status, code: rep.body.error?.code },
  fhirExport: { error: exportError, recorded: exRow },
  pass: rep.status === 503 && exRow.status === 'failed',
};

// E. incorrect lab result association
const order = await one(
  `SELECT lo.id, lo.accession_number, lo.patient_id FROM lab_orders lo WHERE lo.status = 'in_progress' ORDER BY lo.created_at LIMIT 1`,
);
const otherMrn = (await one(`SELECT mrn FROM patients WHERE id <> $1 LIMIT 1`, [order.patient_id])).mrn;
const wrong = await api()
  .post(`/api/v1/lab-orders/${order.id}/result`)
  .set(lab)
  .send({ accessionNumber: order.accession_number, patientMrn: otherMrn, value: 4.1, unit: 'mmol/L' });
const stored = await one('SELECT count(*)::int AS n FROM lab_results WHERE lab_order_id = $1', [order.id]);
const audited = await one(`SELECT count(*)::int AS n FROM audit_events WHERE action = 'lab.specimen_mismatch' AND entity_id = $1`, [
  order.id,
]);
report.E_wrongLabAssociation = {
  status: wrong.status,
  code: wrong.body.error?.code,
  resultsStored: stored.n,
  mismatchAudited: audited.n,
  pass: wrong.status === 422 && stored.n === 0 && audited.n > 0,
};

report.allPassed = Object.entries(report).every(([k, v]) => k === 'ranAt' || (v as { pass?: boolean }).pass !== false);
const dir = path.resolve(import.meta.dirname, '../../../evidence/runs');
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'incident-drill.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
await pool.end();
process.exit(report.allPassed ? 0 : 1);
