/** Assessment 02: invoices for finished encounters and simulated payments. */
import { describe, expect, it } from 'vitest';
import { api, ASHA, bearer, BILLING, DR_MEHTA, key, MEERA, patientOf, reauth, RECEPTION, startedEncounter } from '../helpers.js';

async function finishedEncounter() {
  const s = await startedEncounter();
  await api()
    .post(`/api/v1/encounters/${s.encounter.body.data.id}/finish`)
    .set(await bearer(DR_MEHTA));
  return s;
}

describe('invoices', () => {
  it('creates, issues and fully pays an invoice; payments are idempotent', async () => {
    const { encounter, patient } = await finishedEncounter();
    const created = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({
        patientId: patient.id,
        encounterId: encounter.body.data.id,
        lines: [
          { serviceCode: 'CONS-GEN', quantity: 1 },
          { serviceCode: 'LAB-BASIC', quantity: 2 },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ status: 'draft', total: '1500.00', outstanding: '1500.00' });
    expect(created.body.data.invoiceNumber).toMatch(/^INV-\d{6}$/);
    const dup = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({ patientId: patient.id, encounterId: encounter.body.data.id, lines: [{ serviceCode: 'CONS-GEN', quantity: 1 }] });
    expect(dup.body.error.code).toBe('INVOICE_EXISTS');
    const id = created.body.data.id;

    const unissued = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .set('Idempotency-Key', key())
      .send({ amountMinor: 100, method: 'cash_simulated' });
    expect(unissued.body.error.code).toBe('INVALID_TRANSITION');
    expect(
      (
        await api()
          .post(`/api/v1/invoices/${id}/issue`)
          .set(await bearer(BILLING))
      ).body.data.status,
    ).toBe('issued');

    const noKey = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .send({ amountMinor: 100, method: 'cash_simulated' });
    expect(noKey.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    const k = key();
    const pay = { amountMinor: 50_000, method: 'card_simulated', reference: 'SIM-1' };
    const p1 = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .set('Idempotency-Key', k)
      .send(pay);
    const p2 = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .set('Idempotency-Key', k)
      .send(pay);
    expect(p1.status).toBe(201);
    expect(p2.headers['idempotent-replayed']).toBe('true');
    expect(p2.body.data.paid).toBe('500.00');
    const over = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .set('Idempotency-Key', key())
      .send({ amountMinor: 200_000, method: 'cash_simulated' });
    expect(over.body.error).toMatchObject({ code: 'OVERPAYMENT', details: { outstanding: '1000.00' } });
    const rest = await api()
      .post(`/api/v1/invoices/${id}/payments`)
      .set(await bearer(BILLING))
      .set('Idempotency-Key', key())
      .send({ amountMinor: 100_000, method: 'insurance_simulated' });
    expect(rest.body.data).toMatchObject({ status: 'paid', outstanding: '0.00' });
    expect(rest.body.data.payments).toHaveLength(2);
    await reauth(BILLING);
    const voidPaid = await api()
      .post(`/api/v1/invoices/${id}/void`)
      .set(await bearer(BILLING))
      .send({ reason: 'Mistake' });
    expect(voidPaid.body.error.code).toBe('INVALID_TRANSITION');
  });

  it('refuses unfinished encounters and encounters of another patient', async () => {
    const { encounter, patient } = await startedEncounter();
    const res = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({ patientId: patient.id, encounterId: encounter.body.data.id, lines: [{ serviceCode: 'CONS-GEN', quantity: 1 }] });
    expect(res.body.error.code).toBe('ENCOUNTER_NOT_FINISHED');
    const asha = await patientOf(ASHA);
    const other = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({ patientId: asha.id, encounterId: encounter.body.data.id, lines: [{ serviceCode: 'CONS-GEN', quantity: 1 }] });
    expect(other.body.error.code).toBe('PATIENT_MISMATCH');
    const unknown = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({ patientId: asha.id, lines: [{ serviceCode: 'NOPE-1', quantity: 1 }] });
    expect(unknown.body.error.code).toBe('UNKNOWN_SERVICE');
  });

  it('voiding needs re-authentication; patients see only their own issued invoices; reception has no access', async () => {
    const asha = await patientOf(ASHA);
    const inv = await api()
      .post('/api/v1/invoices')
      .set(await bearer(BILLING))
      .send({ patientId: asha.id, lines: [{ serviceCode: 'TELE', quantity: 1 }] });
    const id = inv.body.data.id;
    expect(
      (
        await api()
          .get(`/api/v1/invoices/${id}`)
          .set(await bearer(ASHA))
      ).status,
    ).toBe(404); // drafts are not visible
    await api()
      .post(`/api/v1/invoices/${id}/issue`)
      .set(await bearer(BILLING));
    expect(
      (
        await api()
          .get(`/api/v1/invoices/${id}`)
          .set(await bearer(ASHA))
      ).body.data.total,
    ).toBe('600.00');
    expect(
      (
        await api()
          .get(`/api/v1/invoices/${id}`)
          .set(await bearer(MEERA))
      ).status,
    ).toBe(404);
    expect(
      (
        await api()
          .get('/api/v1/invoices')
          .set(await bearer(RECEPTION))
      ).status,
    ).toBe(403);
    const mine = await api()
      .get('/api/v1/invoices')
      .set(await bearer(ASHA));
    expect(mine.body.data.every((i: { patientId: string }) => i.patientId === asha.id)).toBe(true);
    const { pool } = await import('../../src/db/pool.js');
    const { userId } = await import('../helpers.js');
    await pool.query(`UPDATE sessions SET reauth_at = now() - interval '1 hour' WHERE user_id = $1`, [await userId(BILLING)]);
    const v = await api()
      .post(`/api/v1/invoices/${id}/void`)
      .set(await bearer(BILLING))
      .send({ reason: 'Duplicate invoice' });
    expect(v.body.error.code).toBe('REAUTH_REQUIRED');
    await reauth(BILLING);
    expect(
      (
        await api()
          .post(`/api/v1/invoices/${id}/void`)
          .set(await bearer(BILLING))
          .send({ reason: 'Duplicate invoice' })
      ).body.data.status,
    ).toBe('void');
  });
});
