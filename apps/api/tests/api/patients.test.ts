/** Assessment 02: patient registration, search, demographics and consent endpoints. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import { api, ASHA, bearer, BILLING, DR_MEHTA, key, LAB, newPatient, patientOf, RAVI, RECEPTION } from '../helpers.js';

const valid = {
  givenName: 'Lena',
  familyName: 'Fernandes',
  dateOfBirth: '1985-03-14',
  sex: 'female',
  phone: '+919877700001',
  email: 'lena.f@example.test',
  city: 'Goa',
  consents: { treatment: true, communications: true, data_sharing: false },
};

describe('registration', () => {
  it('registers a synthetic patient with an MRN and records consents and an audit event', async () => {
    const res = await api()
      .post('/api/v1/patients')
      .set(await bearer(RECEPTION))
      .set('Idempotency-Key', key())
      .send(valid);
    expect(res.status).toBe(201);
    expect(res.body.data.mrn).toMatch(/^MRN\d{6}$/);
    const consents = await pool.query('SELECT type, status FROM consents WHERE patient_id = $1 ORDER BY type', [res.body.data.id]);
    expect(consents.rows).toEqual([
      { type: 'communications', status: 'granted' },
      { type: 'data_sharing', status: 'revoked' },
      { type: 'treatment', status: 'granted' },
    ]);
    const audit = await pool.query(`SELECT action FROM audit_events WHERE patient_id = $1 ORDER BY id`, [res.body.data.id]);
    expect(audit.rows.map((r) => r.action)).toContain('patient.registered');
  });

  it('warns about likely duplicates unless confirmed', async () => {
    const dup = await api()
      .post('/api/v1/patients')
      .set(await bearer(RECEPTION))
      .send(valid);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('POSSIBLE_DUPLICATE');
    expect(dup.body.error.details.existingMrn).toMatch(/^MRN/);
    const forced = await api()
      .post('/api/v1/patients')
      .set(await bearer(RECEPTION))
      .send({ ...valid, confirmNotDuplicate: true });
    expect(forced.status).toBe(201);
  });

  it('validates input with field-level messages', async () => {
    const res = await api()
      .post('/api/v1/patients')
      .set(await bearer(RECEPTION))
      .send({ givenName: '', familyName: 'X1<script>', dateOfBirth: '2999-01-01', sex: 'robot', phone: '12345', extra: true });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.error.fields ?? {})).toEqual(expect.arrayContaining(['givenName', 'familyName', 'sex', 'phone']));
    const future = await api()
      .post('/api/v1/patients')
      .set(await bearer(RECEPTION))
      .send({ ...valid, familyName: 'Future', dateOfBirth: '2999-01-01' });
    expect(future.status).toBe(400);
    expect(future.body.error.fields.dateOfBirth[0]).toMatch(/future/);
  });

  it('only reception can register', async () => {
    for (const who of [DR_MEHTA, ASHA, LAB, BILLING]) {
      const r = await api()
        .post('/api/v1/patients')
        .set(await bearer(who))
        .send(valid);
      expect(r.status, who).toBe(403);
    }
  });
});

describe('search and read', () => {
  it('reception searches everyone; doctors only their care-team patients; patients only themselves', async () => {
    const all = await api()
      .get('/api/v1/patients?q=Shah')
      .set(await bearer(RECEPTION));
    expect(all.body.data.map((p: { familyName: string }) => p.familyName)).toContain('Shah');
    const mehta = await api()
      .get('/api/v1/patients?q=Shah')
      .set(await bearer(DR_MEHTA));
    expect(mehta.body.data.find((p: { givenName: string }) => p.givenName === 'Ravi')).toBeUndefined();
    const self = await api()
      .get('/api/v1/patients?limit=100')
      .set(await bearer(ASHA));
    expect(self.body.data).toHaveLength(1);
    expect(self.body.data[0].givenName).toBe('Asha');
  });

  it('the lab sees identification only (no contact details)', async () => {
    const ravi = await patientOf(RAVI); // has an open lab order
    const lab = await api()
      .get(`/api/v1/patients/${ravi.id}`)
      .set(await bearer(LAB));
    expect(lab.status).toBe(200);
    expect(lab.body.data).toMatchObject({ mrn: ravi.mrn, accessBasis: 'lab' });
    expect(lab.body.data.phone).toBeUndefined();
    expect(lab.body.data.email).toBeUndefined();
  });

  it('paginates with a stable cursor and rejects a bad one', async () => {
    const first = await api()
      .get('/api/v1/patients?limit=5')
      .set(await bearer(RECEPTION));
    const second = await api()
      .get(`/api/v1/patients?limit=5&cursor=${first.body.page.nextCursor}`)
      .set(await bearer(RECEPTION));
    const ids = new Set([...first.body.data, ...second.body.data].map((p: { id: string }) => p.id));
    expect(ids.size).toBe(10);
    expect(
      (
        await api()
          .get('/api/v1/patients?cursor=@@bad')
          .set(await bearer(RECEPTION))
      ).status,
    ).toBe(400);
  });
});

describe('updates', () => {
  it('uses optimistic concurrency (If-Match) and returns the new version', async () => {
    const p = await newPatient();
    const ok = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(await bearer(RECEPTION))
      .set('If-Match', '"1"')
      .send({ city: 'Nagpur' });
    expect(ok.status).toBe(200);
    expect(ok.headers.etag).toBe('"2"');
    const stale = await api()
      .patch(`/api/v1/patients/${p.id}`)
      .set(await bearer(RECEPTION))
      .set('If-Match', '"1"')
      .send({ city: 'Agra' });
    expect(stale.status).toBe(412);
    expect(stale.body.error.code).toBe('VERSION_MISMATCH');
  });

  it('patients may update contact details but not identity fields', async () => {
    const asha = await patientOf(ASHA);
    expect(
      (
        await api()
          .patch(`/api/v1/patients/${asha.id}`)
          .set(await bearer(ASHA))
          .send({ city: 'Pune' })
      ).status,
    ).toBe(200);
    const name = await api()
      .patch(`/api/v1/patients/${asha.id}`)
      .set(await bearer(ASHA))
      .send({ givenName: 'Someone' });
    expect(name.status).toBe(403);
  });
});

describe('consents', () => {
  it('patients change their own consent in the portal; history is kept', async () => {
    const meera = await patientOf('meera.patient@medicore.test');
    const res = await api()
      .put(`/api/v1/patients/${meera.id}/consents/research`)
      .set(await bearer('meera.patient@medicore.test'))
      .send({ status: 'revoked' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ status: 'revoked', method: 'portal' });
    const view = await api()
      .get(`/api/v1/patients/${meera.id}/consents`)
      .set(await bearer('meera.patient@medicore.test'));
    expect(view.body.data.history[0]).toMatchObject({ type: 'research', status: 'revoked' });
    await expect(pool.query('UPDATE consent_events SET status = $1', ['granted'])).rejects.toThrow(/append-only/);
  });

  it('staff must record a real method; doctors cannot change consent', async () => {
    const p = await newPatient();
    const portal = await api()
      .put(`/api/v1/patients/${p.id}/consents/research`)
      .set(await bearer(RECEPTION))
      .send({ status: 'granted', method: 'portal' });
    expect(portal.status).toBe(400);
    const paper = await api()
      .put(`/api/v1/patients/${p.id}/consents/research`)
      .set(await bearer(RECEPTION))
      .send({ status: 'granted', method: 'paper' });
    expect(paper.status).toBe(200);
    const doc = await api()
      .put(`/api/v1/patients/${p.id}/consents/research`)
      .set(await bearer(DR_MEHTA))
      .send({ status: 'granted' });
    expect(doc.status).toBe(403);
    const bad = await api()
      .put(`/api/v1/patients/${p.id}/consents/marketing`)
      .set(await bearer(RECEPTION))
      .send({ status: 'granted' });
    expect(bad.status).toBe(400);
  });
});
