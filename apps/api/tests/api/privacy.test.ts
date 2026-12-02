/**
 * Assessments 04 and 12: least privilege, record-level authorization, IDOR, break-glass, consent-aware
 * workflows, access auditing, and append-only audit history.
 */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import {
  ADMIN,
  api,
  ASHA,
  bearer,
  BILLING,
  DR_MEHTA,
  DR_RAO,
  drainOutbox,
  LAB,
  MEERA,
  NURSE,
  NURSE_DAS,
  patientOf,
  RAVI,
  reauth,
  RECEPTION,
  startedEncounter,
  tokenFor,
  userId,
} from '../helpers.js';

describe('record-level authorization (cross-patient access)', () => {
  it('a doctor outside the care team gets 404 for another patient, and the attempt is logged', async () => {
    const ravi = await patientOf(RAVI);
    for (const path of ['', '/summary', '/encounters', '/prescriptions', '/lab-results']) {
      const r = await api()
        .get(`/api/v1/patients/${ravi.id}${path}`)
        .set(await bearer(DR_MEHTA));
      expect(r.status, path).toBe(404);
      expect(r.body.error.code).toBe('NOT_FOUND');
    }
    const log = await pool.query(
      `SELECT outcome, basis FROM record_access_log WHERE patient_id = $1 AND actor_id = $2 ORDER BY id DESC LIMIT 5`,
      [ravi.id, await userId(DR_MEHTA)],
    );
    expect(log.rows.every((r) => r.outcome === 'denied' && r.basis === 'none')).toBe(true);
  });

  it('the treating doctor and the assigned nurse can read the record', async () => {
    const ravi = await patientOf(RAVI);
    const rao = await api()
      .get(`/api/v1/patients/${ravi.id}/summary`)
      .set(await bearer(DR_RAO));
    expect(rao.status).toBe(200);
    expect(rao.body.data.accessBasis).toBe('care_team');
    expect(
      (
        await api()
          .get(`/api/v1/patients/${ravi.id}/summary`)
          .set(await bearer(NURSE_DAS))
      ).status,
    ).toBe(200);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${ravi.id}/summary`)
          .set(await bearer(NURSE))
      ).status,
    ).toBe(404);
  });

  it('patients cannot read each other (IDOR on every record type)', async () => {
    const ravi = await patientOf(RAVI);
    const { rows } = await pool.query(
      `SELECT (SELECT id FROM encounters WHERE patient_id = $1 LIMIT 1) AS enc, (SELECT id FROM lab_orders WHERE patient_id = $1 LIMIT 1) AS lab,
              (SELECT id FROM appointments WHERE patient_id = $1 LIMIT 1) AS appt`,
      [ravi.id],
    );
    const auth = await bearer(ASHA);
    expect((await api().get(`/api/v1/patients/${ravi.id}`).set(auth)).status).toBe(404);
    expect((await api().get(`/api/v1/encounters/${rows[0].enc}`).set(auth)).status).toBe(404);
    expect((await api().get(`/api/v1/lab-orders/${rows[0].lab}`).set(auth)).status).toBe(404);
    expect((await api().get(`/api/v1/appointments/${rows[0].appt}`).set(auth)).status).toBe(404);
    expect((await api().get(`/api/v1/patients/not-a-uuid`).set(auth)).status).toBe(400);
  });

  it('roles without clinical rights get 403 for clinical data even when they can see demographics', async () => {
    const asha = await patientOf(ASHA);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}`)
          .set(await bearer(RECEPTION))
      ).status,
    ).toBe(200);
    for (const who of [RECEPTION, BILLING, ADMIN]) {
      expect(
        (
          await api()
            .get(`/api/v1/patients/${asha.id}/summary`)
            .set(await bearer(who))
        ).status,
        who,
      ).toBe(403);
      expect(
        (
          await api()
            .get(`/api/v1/patients/${asha.id}/encounters`)
            .set(await bearer(who))
        ).status,
        who,
      ).toBe(403);
    }
    // The administrator manages the system, not patient care: no demographics either.
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}`)
          .set(await bearer(ADMIN))
      ).status,
    ).toBe(403);
  });

  it('patients see only verified results and confirmed diagnoses in their own record', async () => {
    const asha = await patientOf(ASHA);
    const res = await api()
      .get(`/api/v1/patients/${asha.id}/summary`)
      .set(await bearer(ASHA));
    expect(res.status).toBe(200);
    expect(res.body.data.accessBasis).toBe('self');
    expect(res.body.data.labResults.every((l: { status: string }) => l.status === 'verified')).toBe(true);
  });
});

describe('break-glass emergency access', () => {
  it('needs a real reason, grants time-limited access, is audited and alerts administrators', async () => {
    const ravi = await patientOf(RAVI);
    const short = await api()
      .post(`/api/v1/patients/${ravi.id}/break-glass`)
      .set(await bearer(DR_MEHTA))
      .send({ reason: 'need it' });
    expect(short.status).toBe(400);
    expect(
      (
        await api()
          .post(`/api/v1/patients/${ravi.id}/break-glass`)
          .set(await bearer(RECEPTION))
          .send({ reason: 'x'.repeat(30) })
      ).status,
    ).toBe(403);
    const ok = await api()
      .post(`/api/v1/patients/${ravi.id}/break-glass`)
      .set(await bearer(DR_MEHTA))
      .send({ reason: 'Patient collapsed in the corridor; treating doctor unavailable' });
    expect(ok.status).toBe(201);
    const hours = (new Date(ok.body.data.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(3.9);
    expect(hours).toBeLessThanOrEqual(4);
    const read = await api()
      .get(`/api/v1/patients/${ravi.id}/summary`)
      .set(await bearer(DR_MEHTA));
    expect(read.status).toBe(200);
    expect(read.body.data.accessBasis).toBe('break_glass');
    // Break-glass access cannot be used to add other people to the team.
    const assign = await api()
      .post(`/api/v1/patients/${ravi.id}/care-team`)
      .set(await bearer(DR_MEHTA))
      .send({ userId: await userId(NURSE), relationship: 'nurse' });
    expect(assign.status).toBe(403);
    const audit = await pool.query(`SELECT action FROM audit_events WHERE patient_id = $1 AND action = 'record.break_glass'`, [ravi.id]);
    expect(audit.rowCount).toBeGreaterThan(0);
    await drainOutbox();
    const alerts = await pool.query(`SELECT 1 FROM notifications WHERE template = 'security.break_glass' AND user_id = $1`, [
      await userId(ADMIN),
    ]);
    expect(alerts.rowCount).toBeGreaterThan(0);
    const summary = await api()
      .get('/api/v1/admin/security/summary')
      .set(await bearer(ADMIN));
    expect(summary.body.data.breakGlass[0]).toMatchObject({ mrn: ravi.mrn, actor_name: 'Dr Arjun Mehta' });
    // Expired grant: access ends by itself.
    await pool.query(
      `UPDATE care_team_members SET starts_at = now() - interval '5 hours', ends_at = now() - interval '1 minute' WHERE patient_id = $1 AND relationship = 'break_glass'`,
      [ravi.id],
    );
    expect(
      (
        await api()
          .get(`/api/v1/patients/${ravi.id}/summary`)
          .set(await bearer(DR_MEHTA))
      ).status,
    ).toBe(404);
  });
});

describe('care team', () => {
  it('the attending doctor assigns and removes a nurse; access follows', async () => {
    const asha = await patientOf(ASHA);
    const das = await userId(NURSE_DAS);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/summary`)
          .set(await bearer(NURSE_DAS))
      ).status,
    ).toBe(404);
    const add = await api()
      .post(`/api/v1/patients/${asha.id}/care-team`)
      .set(await bearer(DR_MEHTA))
      .send({ userId: das, relationship: 'nurse' });
    expect(add.status).toBe(201);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/summary`)
          .set(await bearer(NURSE_DAS))
      ).status,
    ).toBe(200);
    const wrongRole = await api()
      .post(`/api/v1/patients/${asha.id}/care-team`)
      .set(await bearer(DR_MEHTA))
      .send({ userId: await userId(LAB), relationship: 'nurse' });
    expect(wrongRole.status).toBe(422);
    await api()
      .delete(`/api/v1/patients/${asha.id}/care-team/${add.body.data.id}`)
      .set(await bearer(DR_MEHTA));
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/summary`)
          .set(await bearer(NURSE_DAS))
      ).status,
    ).toBe(404);
  });
});

describe('access auditing', () => {
  it('patients can see who accessed their record; other patients cannot', async () => {
    const asha = await patientOf(ASHA);
    await api()
      .get(`/api/v1/patients/${asha.id}/summary`)
      .set(await bearer(DR_MEHTA));
    const log = await api()
      .get(`/api/v1/patients/${asha.id}/access-log?limit=50`)
      .set(await bearer(ASHA));
    expect(log.status).toBe(200);
    expect(
      log.body.data.some((e: { actor_name: string; basis: string }) => e.actor_name === 'Dr Arjun Mehta' && e.basis === 'care_team'),
    ).toBe(true);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/access-log`)
          .set(await bearer(MEERA))
      ).status,
    ).toBe(404);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/access-log`)
          .set(await bearer(DR_MEHTA))
      ).status,
    ).toBe(403);
    expect(
      (
        await api()
          .get(`/api/v1/patients/${asha.id}/access-log`)
          .set(await bearer(ADMIN))
      ).status,
    ).toBe(200);
  });

  it('the security summary flags staff with repeated denied attempts', async () => {
    const ravi = await patientOf(RAVI);
    for (let i = 0; i < 6; i++)
      await api()
        .get(`/api/v1/patients/${ravi.id}/summary`)
        .set(await bearer(NURSE));
    const res = await api()
      .get('/api/v1/admin/security/summary?threshold=5')
      .set(await bearer(ADMIN));
    const row = res.body.data.deniedByActor.find((r: { actor_name: string }) => r.actor_name === 'Anita Thomas');
    expect(row.suspicious).toBe(true);
    const denied = await api()
      .get('/api/v1/admin/access-log?outcome=denied&limit=5')
      .set(await bearer(ADMIN));
    expect(denied.body.data.every((e: { outcome: string }) => e.outcome === 'denied')).toBe(true);
  });

  it('audit and access logs are append-only, even for the database owner', async () => {
    await expect(pool.query(`UPDATE audit_events SET action = 'x' WHERE id = (SELECT min(id) FROM audit_events)`)).rejects.toThrow(
      /append-only/,
    );
    await expect(pool.query(`DELETE FROM audit_events`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`TRUNCATE audit_events`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`DELETE FROM record_access_log`)).rejects.toThrow(/append-only/);
    await expect(pool.query(`UPDATE consent_events SET note = 'x'`)).rejects.toThrow(/append-only/);
  });

  it('notes text never goes into the audit trail', async () => {
    const { encounter } = await startedEncounter();
    await api()
      .patch(`/api/v1/encounters/${encounter.body.data.id}`)
      .set(await bearer(DR_MEHTA))
      .send({ clinicalNotes: 'SECRET-NOTE-TEXT synthetic' });
    const { rows } = await pool.query(`SELECT after::text AS a FROM audit_events WHERE entity_id = $1`, [encounter.body.data.id]);
    expect(rows.some((r) => r.a?.includes('SECRET-NOTE-TEXT'))).toBe(false);
  });
});

describe('consent-aware workflows', () => {
  it('without treatment consent the encounter cannot start', async () => {
    const res = await startedEncounter({ treatment: false, communications: true });
    expect(res.encounter.status).toBe(422);
    expect(res.encounter.body.error).toMatchObject({ code: 'CONSENT_REQUIRED', details: { consentType: 'treatment' } });
  });

  it('messages are suppressed when the patient has withdrawn communications consent', async () => {
    const meera = await patientOf(MEERA); // communications not granted
    const { notifyPatient } = await import('../../src/modules/appointments/service.js');
    await notifyPatient(pool, meera.id, 'test.message', 'Hello', 'Synthetic message', `test-suppress-${Date.now()}`);
    await drainOutbox();
    const { rows } = await pool.query(`SELECT status FROM notifications WHERE patient_id = $1 AND template = 'test.message'`, [meera.id]);
    expect(rows[0].status).toBe('suppressed');
  });
});

describe('sessions and least privilege', () => {
  it('a role change takes effect immediately (sessions revoked) and needs re-authentication', async () => {
    const nurse = await userId('nurse.das@medicore.test');
    const token = await tokenFor('nurse.das@medicore.test', true);
    const noReauth = await api()
      .patch(`/api/v1/admin/users/${nurse}`)
      .set({ Authorization: `Bearer ${await tokenFor(ADMIN, true)}` })
      .send({ disabled: true });
    // Fresh login counts as recent authentication, so force the window closed first.
    await pool.query(`UPDATE sessions SET reauth_at = now() - interval '1 hour' WHERE user_id = $1`, [await userId(ADMIN)]);
    const blocked = await api()
      .patch(`/api/v1/admin/users/${nurse}`)
      .set(await bearer(ADMIN))
      .send({ disabled: true });
    expect([noReauth.status, blocked.status]).toContain(403);
    expect(blocked.body.error.code).toBe('REAUTH_REQUIRED');
    await reauth(ADMIN);
    const ok = await api()
      .patch(`/api/v1/admin/users/${nurse}`)
      .set(await bearer(ADMIN))
      .send({ disabled: true });
    expect(ok.status).toBe(200);
    const after = await api()
      .get('/api/v1/me/profile')
      .set({ Authorization: `Bearer ${token}` });
    expect(after.status).toBe(401);
    await reauth(ADMIN);
    await api()
      .patch(`/api/v1/admin/users/${nurse}`)
      .set(await bearer(ADMIN))
      .send({ disabled: false });
    const self = await api()
      .patch(`/api/v1/admin/users/${await userId(ADMIN)}`)
      .set(await bearer(ADMIN))
      .send({ role: 'doctor' });
    expect(self.body.error.code).toBe('CANNOT_CHANGE_SELF');
  });

  it('every staff role must use MFA (database rule)', async () => {
    await expect(pool.query(`UPDATE users SET mfa_enabled = false WHERE email = $1`, [LAB])).rejects.toMatchObject({
      constraint: 'staff_mfa_required',
    });
  });
});
