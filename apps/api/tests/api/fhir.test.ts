/** Assessment 08: FHIR exchange against the local FHIR mock (real HTTP), consent checks and failure handling. */
import { beforeEach, describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { api, ASHA, bearer, DR_MEHTA, DR_RAO, drainOutbox, fhirMock, patientOf, RAVI, RECEPTION } from '../helpers.js';

beforeEach(async () => {
  await fhirMock('/_mock/reset', {});
});

describe('local FHIR views', () => {
  it('returns a FHIR R4 Patient and $everything bundle with the test-data security label', async () => {
    const asha = await patientOf(ASHA);
    const p = await api()
      .get(`/api/v1/fhir/Patient/${asha.id}`)
      .set(await bearer(DR_MEHTA));
    expect(p.status).toBe(200);
    expect(p.headers['content-type']).toContain('application/fhir+json');
    const body = JSON.parse(p.text);
    expect(body).toMatchObject({ resourceType: 'Patient', gender: 'female', birthDate: '1988-04-12' });
    expect(body.meta.security[0].code).toBe('HTEST');
    const all = JSON.parse(
      (
        await api()
          .get(`/api/v1/fhir/Patient/${asha.id}/$everything`)
          .set(await bearer(DR_MEHTA))
      ).text,
    );
    const types = all.entry.map((e: { resource: { resourceType: string } }) => e.resource.resourceType);
    expect(types).toEqual(expect.arrayContaining(['Patient', 'Appointment', 'Encounter', 'Observation']));
    const obs = all.entry.find((e: { resource: { resourceType: string } }) => e.resource.resourceType === 'Observation').resource;
    expect(obs.code.coding[0]).toMatchObject({ system: 'http://loinc.org', code: '1558-6' });
    expect(obs.interpretation[0].coding[0].code).toBe('H');
  });

  it('refuses $everything without data-sharing consent and hides other patients', async () => {
    const ravi = await patientOf(RAVI); // data_sharing revoked
    const res = await api()
      .get(`/api/v1/fhir/Patient/${ravi.id}/$everything`)
      .set(await bearer(DR_RAO));
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('CONSENT_REQUIRED');
    expect(
      (
        await api()
          .get(`/api/v1/fhir/Patient/${ravi.id}`)
          .set(await bearer(DR_MEHTA))
      ).status,
    ).toBe(404);
  });
});

describe('export', () => {
  it('pushes Patient, Appointment, Encounter and Observation; a second run changes nothing (idempotent)', async () => {
    const asha = await patientOf(ASHA);
    const req = await api()
      .post('/api/v1/fhir/exports')
      .set(await bearer(DR_MEHTA))
      .send({ patientId: asha.id });
    expect(req.status).toBe(202);
    await drainOutbox();
    const ex = (await pool.query('SELECT status, summary FROM fhir_exchanges WHERE id = $1', [req.body.data.id])).rows[0];
    expect(ex.status).toBe('succeeded');
    expect(ex.summary.pushed).toBeGreaterThanOrEqual(4);
    const stats = await fhirMock('/_mock/stats');
    expect(stats.Patient).toBe(4); // 3 seeded in the mock + Asha
    expect(stats.Observation).toBeGreaterThanOrEqual(1);
    const remote = await fhirMock(`/fhir/Patient?identifier=urn:medicore:id|${asha.id}`);
    expect(remote.total).toBe(1);

    const again = await api()
      .post('/api/v1/fhir/exports')
      .set(await bearer(DR_MEHTA))
      .send({ patientId: asha.id });
    await drainOutbox();
    const second = (await pool.query('SELECT status, summary FROM fhir_exchanges WHERE id = $1', [again.body.data.id])).rows[0];
    expect(second.summary.pushed ?? 0).toBe(0);
    expect(second.summary.unchanged).toBe(ex.summary.pushed);
    expect((await fhirMock('/_mock/stats')).Patient).toBe(4);
  });

  it('consent is re-checked when the job runs: revoking after the request blocks the export', async () => {
    const asha = await patientOf(ASHA);
    const req = await api()
      .post('/api/v1/fhir/exports')
      .set(await bearer(DR_MEHTA))
      .send({ patientId: asha.id });
    await api()
      .put(`/api/v1/patients/${asha.id}/consents/data_sharing`)
      .set(await bearer(ASHA))
      .send({ status: 'revoked' });
    await drainOutbox();
    const ex = (await pool.query('SELECT status, error FROM fhir_exchanges WHERE id = $1', [req.body.data.id])).rows[0];
    expect(ex.status).toBe('blocked');
    expect((await fhirMock('/_mock/stats')).Patient).toBe(3);
    const refused = await api()
      .post('/api/v1/fhir/exports')
      .set(await bearer(DR_MEHTA))
      .send({ patientId: asha.id });
    expect(refused.body.error.code).toBe('CONSENT_REQUIRED');
    await api()
      .put(`/api/v1/patients/${asha.id}/consents/data_sharing`)
      .set(await bearer(ASHA))
      .send({ status: 'granted' });
  });

  it('an outage at the FHIR server is retried, then recorded as failed with a failed job to retry', async () => {
    const asha = await patientOf(ASHA);
    await fhirMock('/_mock/faults', { failureRate: 1, status: 503 });
    const req = await api()
      .post('/api/v1/fhir/exports')
      .set(await bearer(DR_MEHTA))
      .send({ patientId: asha.id, force: true });
    const { runExport } = await import('../../src/modules/fhir/service.js');
    await expect(runExport(req.body.data.id, 5, 5)).rejects.toThrow(/503/);
    const ex = (await pool.query('SELECT status, error FROM fhir_exchanges WHERE id = $1', [req.body.data.id])).rows[0];
    expect(ex).toMatchObject({ status: 'failed' });
    expect(ex.error).toMatch(/503/);
    await fhirMock('/_mock/faults', { failureRate: 0 });
    await pool.query(`UPDATE fhir_exchanges SET status = 'queued' WHERE id = $1`, [req.body.data.id]);
    expect(await runExport(req.body.data.id)).toMatchObject({ pushed: expect.any(Number) });
  });

  it('only doctors with access can export', async () => {
    const asha = await patientOf(ASHA);
    expect(
      (
        await api()
          .post('/api/v1/fhir/exports')
          .set(await bearer(RECEPTION))
          .send({ patientId: asha.id })
      ).status,
    ).toBe(403);
    expect(
      (
        await api()
          .post('/api/v1/fhir/exports')
          .set(await bearer(DR_RAO))
          .send({ patientId: asha.id })
      ).status,
    ).toBe(404);
  });
});

describe('import', () => {
  it('imports a synthetic patient once, re-imports idempotently and rejects invalid resources', async () => {
    const first = await api()
      .post('/api/v1/fhir/imports')
      .set(await bearer(RECEPTION))
      .send({ remotePatientId: 'syn-pat-1' });
    expect(first.status).toBe(202);
    await drainOutbox();
    const ex = (await pool.query('SELECT status, summary FROM fhir_exchanges WHERE id = $1', [first.body.data.id])).rows[0];
    expect(ex.status).toBe('succeeded');
    expect(ex.summary.mrn).toMatch(/^MRN/);
    const again = await api()
      .post('/api/v1/fhir/imports')
      .set(await bearer(RECEPTION))
      .send({ remotePatientId: 'syn-pat-1' });
    await drainOutbox();
    const ex2 = (await pool.query('SELECT summary FROM fhir_exchanges WHERE id = $1', [again.body.data.id])).rows[0];
    expect(ex2.summary).toMatchObject({ mrn: ex.summary.mrn, created: false });
    const { rows } = await pool.query(`SELECT count(*)::int AS n FROM patients WHERE fhir_source LIKE '%syn-pat-1'`);
    expect(rows[0].n).toBe(1);

    const bad = await api()
      .post('/api/v1/fhir/imports')
      .set(await bearer(RECEPTION))
      .send({ remotePatientId: 'syn-bad-1' });
    await drainOutbox();
    const exBad = (await pool.query('SELECT status, summary FROM fhir_exchanges WHERE id = $1', [bad.body.data.id])).rows[0];
    expect(exBad.status).toBe('failed');
    expect(exBad.summary.problems).toEqual(expect.arrayContaining([expect.stringMatching(/birthDate/), expect.stringMatching(/given/)]));
    const missing = await api()
      .post('/api/v1/fhir/imports')
      .set(await bearer(RECEPTION))
      .send({ remotePatientId: 'does-not-exist' });
    await drainOutbox();
    expect((await pool.query('SELECT error FROM fhir_exchanges WHERE id = $1', [missing.body.data.id])).rows[0].error).toMatch(/not found/);
    expect(
      (
        await api()
          .post('/api/v1/fhir/imports')
          .set(await bearer(RECEPTION))
          .send({ remotePatientId: '../etc' })
      ).status,
    ).toBe(400);
    const list = await api()
      .get('/api/v1/fhir/exchanges')
      .set(await bearer(RECEPTION));
    expect(list.body.data.exchanges.length).toBeGreaterThanOrEqual(3);
  });
});
