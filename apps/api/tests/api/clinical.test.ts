/** Assessments 02, 07 and 12: encounter lifecycle, prescriptions with safety checks, the lab workflow. */
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import {
  api,
  ASHA,
  bearer,
  DR_MEHTA,
  DR_RAO,
  drainOutbox,
  LAB,
  NURSE,
  patientOf,
  RECEPTION,
  startedEncounter,
  userId,
} from '../helpers.js';

const rx = { medicationCode: 'PARA500', dose: 500, unit: 'mg', route: 'oral', frequencyPerDay: 3, durationDays: 5 };

describe('encounter lifecycle', () => {
  it('starts from a checked-in appointment, records vitals and notes, finishes and completes the appointment', async () => {
    const { encounter, appointmentId } = await startedEncounter();
    expect(encounter.status).toBe(201);
    const id = encounter.body.data.id;
    const appt = await api()
      .get(`/api/v1/appointments/${appointmentId}`)
      .set(await bearer(RECEPTION));
    expect(appt.body.data.status).toBe('in_progress');

    const vitals = await api()
      .patch(`/api/v1/encounters/${id}`)
      .set(await bearer(NURSE))
      .send({ vitals: { systolic: 120, diastolic: 80, spo2: 97 } });
    // Nurse Thomas is not on this new patient's team.
    expect(vitals.status).toBe(404);
    const byDoctor = await api()
      .patch(`/api/v1/encounters/${id}`)
      .set(await bearer(DR_MEHTA))
      .set('If-Match', '"1"')
      .send({
        chiefComplaint: 'Cough',
        clinicalNotes: 'Synthetic note',
        vitals: { systolic: 118, diastolic: 76, heartRate: 72, temperatureC: 37.1 },
      });
    expect(byDoctor.status).toBe(200);
    expect(byDoctor.body.data.vitals).toMatchObject({ systolic: 118, temperatureC: 37.1 });
    const stale = await api()
      .patch(`/api/v1/encounters/${id}`)
      .set(await bearer(DR_MEHTA))
      .set('If-Match', '"1"')
      .send({ clinicalNotes: 'x' });
    expect(stale.status).toBe(412);
    const badVitals = await api()
      .patch(`/api/v1/encounters/${id}`)
      .set(await bearer(DR_MEHTA))
      .send({ vitals: { systolic: 80, diastolic: 120, spo2: 140 } });
    expect(badVitals.status).toBe(400);
    expect(Object.keys(badVitals.body.error.fields)).toEqual(expect.arrayContaining(['vitals.spo2']));

    const dx = await api()
      .post(`/api/v1/encounters/${id}/diagnoses`)
      .set(await bearer(DR_MEHTA))
      .send({ code: 'j06.9', description: 'Upper respiratory infection (synthetic)' });
    expect(dx.status).toBe(201);
    expect(dx.body.data.code).toBe('J06.9');
    expect(
      (
        await api()
          .post(`/api/v1/encounters/${id}/diagnoses`)
          .set(await bearer(DR_MEHTA))
          .send({ code: 'cough', description: 'x' })
      ).status,
    ).toBe(400);

    const fin = await api()
      .post(`/api/v1/encounters/${id}/finish`)
      .set(await bearer(DR_MEHTA));
    expect(fin.status).toBe(200);
    expect(fin.body.data.status).toBe('finished');
    expect(
      (
        await api()
          .get(`/api/v1/appointments/${appointmentId}`)
          .set(await bearer(RECEPTION))
      ).body.data.status,
    ).toBe('completed');
    const again = await api()
      .post(`/api/v1/encounters/${id}/finish`)
      .set(await bearer(DR_MEHTA));
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
    const late = await api()
      .post(`/api/v1/encounters/${id}/diagnoses`)
      .set(await bearer(DR_MEHTA))
      .send({ code: 'R05', description: 'Cough' });
    expect(late.body.error.code).toBe('ENCOUNTER_NOT_ACTIVE');
  });

  it('only the booked doctor can start the visit, and only after check-in', async () => {
    const { appointmentId } = await startedEncounter();
    const other = await api()
      .post(`/api/v1/appointments/${appointmentId}/encounter`)
      .set(await bearer(DR_RAO))
      .send({});
    expect(other.status).toBe(404);
    const twice = await api()
      .post(`/api/v1/appointments/${appointmentId}/encounter`)
      .set(await bearer(DR_MEHTA))
      .send({});
    expect(twice.status).toBe(409);
  });
});

describe('prescriptions (invalid prescriptions are refused by the server)', () => {
  it.each([
    [{ medicationCode: 'NOPE99' }, 'UNKNOWN_MEDICATION'],
    [{ unit: 'g' }, 'UNIT_MISMATCH'],
    [{ route: 'iv' }, 'INVALID_ROUTE'],
    [{ dose: 5000 }, 'DOSE_OUT_OF_RANGE'],
    [{ dose: 100 }, 'DOSE_OUT_OF_RANGE'],
    [{ dose: 1000, frequencyPerDay: 6 }, 'DAILY_DOSE_EXCEEDED'],
  ])('rejects %o with %s', async (change, code) => {
    const { encounter } = await startedEncounter();
    const res = await api()
      .post(`/api/v1/encounters/${encounter.body.data.id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send({ ...rx, ...change });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe(code);
  });

  it('validates shape: negative dose, missing fields, fractional frequency', async () => {
    const { encounter } = await startedEncounter();
    const res = await api()
      .post(`/api/v1/encounters/${encounter.body.data.id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send({ dose: -1, frequencyPerDay: 1.5 });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(
      expect.arrayContaining(['medicationCode', 'dose', 'frequencyPerDay', 'unit', 'route']),
    );
  });

  it('blocks allergy conflicts unless a reason is given, and duplicate therapy', async () => {
    const { encounter, patient } = await startedEncounter();
    await api()
      .post(`/api/v1/patients/${patient.id}/allergies`)
      .set(await bearer(DR_MEHTA))
      .send({ substance: 'penicillin', severity: 'severe' });
    const amox = { ...rx, medicationCode: 'AMOX500', dose: 500, frequencyPerDay: 3 };
    const blocked = await api()
      .post(`/api/v1/encounters/${encounter.body.data.id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send(amox);
    expect(blocked.body.error.code).toBe('ALLERGY_CONFLICT');
    const override = await api()
      .post(`/api/v1/encounters/${encounter.body.data.id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send({ ...amox, allergyOverrideReason: 'Tolerated previously under supervision (synthetic)' });
    expect(override.status).toBe(201);
    const dup = await api()
      .post(`/api/v1/encounters/${encounter.body.data.id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send({ ...amox, allergyOverrideReason: 'Tolerated previously under supervision (synthetic)' });
    expect(dup.body.error.code).toBe('DUPLICATE_THERAPY');
  });

  it('draft -> signed -> completed; drafts block finishing; nurses cannot prescribe', async () => {
    const { encounter } = await startedEncounter();
    const id = encounter.body.data.id;
    expect(
      (
        await api()
          .post(`/api/v1/encounters/${id}/prescriptions`)
          .set(await bearer(NURSE))
          .send(rx)
      ).status,
    ).toBe(403);
    const draft = await api()
      .post(`/api/v1/encounters/${id}/prescriptions`)
      .set(await bearer(DR_MEHTA))
      .send(rx);
    expect(draft.status).toBe(201);
    expect(draft.body.data.status).toBe('draft');
    const blocked = await api()
      .post(`/api/v1/encounters/${id}/finish`)
      .set(await bearer(DR_MEHTA));
    expect(blocked.body.error.code).toBe('UNSIGNED_PRESCRIPTIONS');
    const signed = await api()
      .post(`/api/v1/prescriptions/${draft.body.data.id}/sign`)
      .set(await bearer(DR_MEHTA));
    expect(signed.body.data.status).toBe('active');
    expect(signed.body.data.signed_at).toBeTruthy();
    const resign = await api()
      .post(`/api/v1/prescriptions/${draft.body.data.id}/sign`)
      .set(await bearer(DR_MEHTA));
    expect(resign.body.error.code).toBe('INVALID_TRANSITION');
    const noReason = await api()
      .post(`/api/v1/prescriptions/${draft.body.data.id}/cancel`)
      .set(await bearer(DR_MEHTA))
      .send({});
    expect(noReason.status).toBe(400);
    expect(
      (
        await api()
          .post(`/api/v1/encounters/${id}/finish`)
          .set(await bearer(DR_MEHTA))
      ).status,
    ).toBe(200);
  });
});

describe('lab workflow (wrong-patient protection)', () => {
  async function orderedLab(test = 'GLU') {
    const s = await startedEncounter();
    const order = await api()
      .post(`/api/v1/encounters/${s.encounter.body.data.id}/lab-orders`)
      .set(await bearer(DR_MEHTA))
      .send({ testCode: test, priority: 'urgent' });
    expect(order.status).toBe(201);
    return { ...s, order: order.body.data as { id: string; accession_number: string; status: string } };
  }

  it('order -> collect -> process -> result -> verify, with unit conversion, flagging and notifications', async () => {
    const { order, patient } = await orderedLab();
    expect(order.accession_number).toMatch(/^ACC\d{6}$/);
    const worklist = await api()
      .get('/api/v1/lab-orders?status=ordered')
      .set(await bearer(LAB));
    expect(worklist.body.data.some((o: { id: string }) => o.id === order.id)).toBe(true);
    const wrongLabel = await api()
      .post(`/api/v1/lab-orders/${order.id}/collect`)
      .set(await bearer(LAB))
      .send({ accessionNumber: 'ACC999999' });
    expect(wrongLabel.body.error.code).toBe('SPECIMEN_MISMATCH');
    expect(
      (
        await api()
          .post(`/api/v1/lab-orders/${order.id}/collect`)
          .set(await bearer(LAB))
          .send({ accessionNumber: order.accession_number })
      ).status,
    ).toBe(200);
    const early = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ accessionNumber: order.accession_number, patientMrn: patient.mrn, value: 5, unit: 'mmol/L' });
    expect(early.body.error.code).toBe('INVALID_TRANSITION');
    expect(
      (
        await api()
          .post(`/api/v1/lab-orders/${order.id}/start`)
          .set(await bearer(LAB))
      ).status,
    ).toBe(200);

    const result = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ accessionNumber: order.accession_number, patientMrn: patient.mrn, value: 25, unit: 'mmol/L' });
    expect(result.status).toBe(201);
    expect(result.body.data).toMatchObject({ unit: 'mg/dL', flag: 'critical_high', entered_unit: 'mmol/L' });
    expect(Number(result.body.data.value)).toBeCloseTo(450.4, 1);
    await drainOutbox();
    const n = await pool.query(`SELECT template, channel FROM notifications WHERE user_id = $1 AND body LIKE $2`, [
      await userId(DR_MEHTA),
      `%${order.accession_number}%`,
    ]);
    expect(n.rows[0]).toMatchObject({ template: 'lab.critical', channel: 'sms' });

    // The patient cannot see it until the doctor verifies it.
    const pid = patient.id;
    const before = await api()
      .get(`/api/v1/lab-orders/${order.id}`)
      .set(await bearer(DR_MEHTA));
    expect(before.body.data.status).toBe('resulted');
    expect(
      (
        await api()
          .post(`/api/v1/lab-orders/${order.id}/verify`)
          .set(await bearer(LAB))
      ).status,
    ).toBe(403);
    const verified = await api()
      .post(`/api/v1/lab-orders/${order.id}/verify`)
      .set(await bearer(DR_MEHTA));
    expect(verified.body.data.status).toBe('verified');
    expect(
      (
        await api()
          .get(`/api/v1/patients/${pid}/lab-results`)
          .set(await bearer(DR_MEHTA))
      ).body.data[0].status,
    ).toBe('verified');
  });

  it('INCIDENT DRILL: a result for the wrong patient is refused and audited, nothing is stored', async () => {
    const first = await orderedLab('K');
    const second = await orderedLab('K');
    for (const o of [first.order, second.order]) {
      await api()
        .post(`/api/v1/lab-orders/${o.id}/collect`)
        .set(await bearer(LAB))
        .send({ accessionNumber: o.accession_number });
      await api()
        .post(`/api/v1/lab-orders/${o.id}/start`)
        .set(await bearer(LAB));
    }
    // The technician enters patient B's MRN against patient A's order (labels swapped).
    const swapped = await api()
      .post(`/api/v1/lab-orders/${first.order.id}/result`)
      .set(await bearer(LAB))
      .send({ accessionNumber: first.order.accession_number, patientMrn: second.patient.mrn, value: 4.2, unit: 'mmol/L' });
    expect(swapped.status).toBe(422);
    expect(swapped.body.error.code).toBe('SPECIMEN_MISMATCH');
    const wrongAccession = await api()
      .post(`/api/v1/lab-orders/${first.order.id}/result`)
      .set(await bearer(LAB))
      .send({ accessionNumber: second.order.accession_number, patientMrn: first.patient.mrn, value: 4.2, unit: 'mmol/L' });
    expect(wrongAccession.body.error.code).toBe('SPECIMEN_MISMATCH');
    expect((await pool.query('SELECT 1 FROM lab_results WHERE lab_order_id = $1', [first.order.id])).rowCount).toBe(0);
    const audit = await pool.query(`SELECT after FROM audit_events WHERE action = 'lab.specimen_mismatch' AND entity_id = $1`, [
      first.order.id,
    ]);
    expect(audit.rowCount).toBe(2);
    // Even a direct database write cannot attach the result to a different patient.
    await expect(
      pool.query(
        `INSERT INTO lab_results (lab_order_id, patient_id, value, unit, entered_value, entered_unit, flag, entered_by) VALUES ($1, $2, 4, 'mmol/L', 4, 'mmol/L', 'normal', $3)`,
        [first.order.id, second.patient.id, await userId(LAB)],
      ),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('missing or implausible values and wrong units are rejected with useful errors', async () => {
    const { order, patient } = await orderedLab('HB');
    await api()
      .post(`/api/v1/lab-orders/${order.id}/collect`)
      .set(await bearer(LAB))
      .send({ accessionNumber: order.accession_number });
    await api()
      .post(`/api/v1/lab-orders/${order.id}/start`)
      .set(await bearer(LAB));
    const base = { accessionNumber: order.accession_number, patientMrn: patient.mrn };
    const missing = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ ...base, unit: 'g/dL' });
    expect(missing.status).toBe(400);
    expect(missing.body.error.fields.value[0]).toMatch(/required/);
    const text = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ ...base, value: '13', unit: 'g/dL' });
    expect(text.status).toBe(400);
    const unit = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ ...base, value: 13, unit: 'mmol/L' });
    expect(unit.body.error).toMatchObject({ code: 'UNIT_NOT_ACCEPTED', details: { acceptedUnits: ['g/dL', 'g/L'] } });
    const implausible = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ ...base, value: 130, unit: 'g/dL' });
    expect(implausible.body.error.code).toBe('IMPLAUSIBLE_VALUE');
    const converted = await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ ...base, value: 130, unit: 'g/L' });
    expect(converted.status).toBe(201);
    expect(Number(converted.body.data.value)).toBe(13);
    expect(converted.body.data.flag).toBe('normal');
  });

  it('amendments supersede (never overwrite) and send the result back for verification', async () => {
    const { order, patient } = await orderedLab('CRP');
    await api()
      .post(`/api/v1/lab-orders/${order.id}/collect`)
      .set(await bearer(LAB))
      .send({ accessionNumber: order.accession_number });
    await api()
      .post(`/api/v1/lab-orders/${order.id}/start`)
      .set(await bearer(LAB));
    await api()
      .post(`/api/v1/lab-orders/${order.id}/result`)
      .set(await bearer(LAB))
      .send({ accessionNumber: order.accession_number, patientMrn: patient.mrn, value: 50, unit: 'mg/L' });
    await api()
      .post(`/api/v1/lab-orders/${order.id}/verify`)
      .set(await bearer(DR_MEHTA));
    const noReason = await api()
      .post(`/api/v1/lab-orders/${order.id}/amend`)
      .set(await bearer(LAB))
      .send({ value: 5, unit: 'mg/L', reason: 'typo' });
    expect(noReason.status).toBe(400);
    const amended = await api()
      .post(`/api/v1/lab-orders/${order.id}/amend`)
      .set(await bearer(LAB))
      .send({ value: 5, unit: 'mg/L', reason: 'Decimal point transcription error' });
    expect(amended.status).toBe(201);
    const detail = await api()
      .get(`/api/v1/lab-orders/${order.id}`)
      .set(await bearer(DR_MEHTA));
    expect(detail.body.data.status).toBe('resulted');
    expect(detail.body.data.results).toHaveLength(2);
    expect(detail.body.data.results.filter((r: { is_current: boolean }) => r.is_current)).toHaveLength(1);
    await expect(pool.query('UPDATE lab_results SET value = 1 WHERE lab_order_id = $1', [order.id])).rejects.toThrow(/immutable/);
    await expect(pool.query('DELETE FROM lab_results WHERE lab_order_id = $1', [order.id])).rejects.toThrow(/cannot be deleted/);
  });

  it('patients see only verified lab orders', async () => {
    const asha = await patientOf(ASHA);
    const res = await api()
      .get(`/api/v1/patients/${asha.id}/lab-results`)
      .set(await bearer(ASHA));
    expect(res.status).toBe(200);
    expect(res.body.data.every((r: { status: string }) => r.status === 'verified')).toBe(true);
    expect(
      (
        await api()
          .get('/api/v1/lab-orders')
          .set(await bearer(ASHA))
      ).status,
    ).toBe(403);
  });
});
