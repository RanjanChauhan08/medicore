/** Assessment 07 / 12 / capstone: availability, time zones, conflicts, cancellation, waiting list. */
import { DateTime } from 'luxon';
import { describe, expect, it } from 'vitest';
import { pool } from '../../src/db/pool.js';
import {
  api,
  ASHA,
  bearer,
  book,
  DR_EVANS,
  DR_MEHTA,
  DR_RAO,
  drainOutbox,
  key,
  LAB,
  makeCurrent,
  MEERA,
  newPatient,
  patientOf,
  RECEPTION,
  at,
  freeDate,
  userId,
} from '../helpers.js';

const url = '/api/v1/appointments';

describe('availability', () => {
  it('lists slots in the doctor’s own time zone and hides booked ones', async () => {
    const date = await freeDate(2);
    const mehta = await userId(DR_MEHTA);
    const before = await api()
      .get(`/api/v1/providers/${mehta}/availability?date=${date}`)
      .set(await bearer(ASHA));
    expect(before.status).toBe(200);
    expect(before.body.data.timezone).toBe('Asia/Kolkata');
    expect(before.body.data.slots[0]).toMatchObject({ localStart: '09:00', localEnd: '09:15', startsAt: `${date}T03:30:00.000Z` });
    expect(before.body.data.slots).toHaveLength(16 + 12); // 09-13 and 14-17 in 15-minute slots

    const p = await newPatient();
    expect((await book(p.id, before.body.data.slots[0].startsAt)).status).toBe(201);
    const after = await api()
      .get(`/api/v1/providers/${mehta}/availability?date=${date}`)
      .set(await bearer(ASHA));
    expect(after.body.data.slots).toHaveLength(27);
    expect(after.body.data.slots[0].localStart).toBe('09:15');
  });

  it('London telehealth slots follow British Summer Time', async () => {
    const evans = await userId(DR_EVANS);
    // Find a Wednesday in summer and in winter within the booking horizon is not always possible, so check whichever offset applies.
    const date = await freeDate(3, 'Europe/London');
    const res = await api()
      .get(`/api/v1/providers/${evans}/availability?date=${date}`)
      .set(await bearer(RECEPTION));
    const first = DateTime.fromISO(res.body.data.slots[0].startsAt).setZone('Europe/London');
    expect(first.toFormat('HH:mm')).toBe('09:00');
    expect(res.body.data.slots).toHaveLength(9); // 09:00-12:00 in 20-minute slots
  });

  it('validates the date and rejects unknown doctors', async () => {
    const mehta = await userId(DR_MEHTA);
    expect(
      (
        await api()
          .get(`/api/v1/providers/${mehta}/availability?date=2026-13-01x`)
          .set(await bearer(ASHA))
      ).status,
    ).toBe(400);
    const missing = await api()
      .get(`/api/v1/providers/00000000-0000-4000-8000-000000000000/availability?date=2030-01-01`)
      .set(await bearer(ASHA));
    expect([404, 422]).toContain(missing.status);
  });
});

describe('booking rules', () => {
  it('books a valid slot, adds the doctor to the care team and notifies the patient', async () => {
    const p = await newPatient();
    const startsAt = at(await freeDate(2, 'Asia/Kolkata'), '10:30', 'Asia/Kolkata');
    const res = await book(p.id, startsAt);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: 'booked', timezone: 'Asia/Kolkata', providerName: 'Dr Arjun Mehta' });
    expect(new Date(res.body.data.endsAt).getTime() - new Date(startsAt).getTime()).toBe(15 * 60_000);
    const team = await pool.query(`SELECT relationship FROM care_team_members WHERE patient_id = $1 AND user_id = $2`, [
      p.id,
      await userId(DR_MEHTA),
    ]);
    expect(team.rows[0].relationship).toBe('attending');
    await drainOutbox();
    const n = await pool.query(`SELECT status, template FROM notifications WHERE patient_id = $1`, [p.id]);
    expect(n.rows).toContainEqual({ status: 'sent', template: 'appointment.booked' });
  });

  it('rejects times outside working hours, off the slot grid, in the past or too far ahead', async () => {
    const p = await newPatient();
    const w = await freeDate(2);
    const cases: [string, string][] = [
      [at(w, '13:15'), 'OUTSIDE_WORKING_HOURS'], // lunch break
      [at(w, '10:07'), 'NOT_ON_SLOT_BOUNDARY'],
      [at(await freeDate(7), '10:00'), 'OUTSIDE_WORKING_HOURS'], // Sunday
      [DateTime.now().minus({ hours: 1 }).toISO()!, 'APPOINTMENT_IN_PAST'],
      [DateTime.now().plus({ days: 200 }).toISO()!, 'BEYOND_BOOKING_HORIZON'],
    ];
    for (const [startsAt, code] of cases) {
      const res = await book(p.id, startsAt);
      expect(res.status, code).toBe(422);
      expect(res.body.error.code).toBe(code);
    }
  });

  it('requires a time zone offset and valid ids', async () => {
    const res = await api()
      .post(url)
      .set(await bearer(RECEPTION))
      .send({ patientId: 'x', providerId: await userId(DR_MEHTA), startsAt: '2030-01-01T10:00:00' });
    expect(res.status).toBe(400);
    expect(Object.keys(res.body.error.fields)).toEqual(expect.arrayContaining(['patientId', 'startsAt']));
  });

  it('prevents overlapping doctor appointments (409) and patient double booking', async () => {
    const [a, b] = [await newPatient(), await newPatient()];
    const t = at(await freeDate(3), '11:00');
    expect((await book(a.id, t)).status).toBe(201);
    const clash = await book(b.id, t);
    expect(clash.status).toBe(409);
    expect(clash.body.error.code).toBe('APPOINTMENT_CONFLICT');
    // A 30-minute booking that starts 15 minutes earlier overlaps too.
    const overlap = await api()
      .post(url)
      .set(await bearer(RECEPTION))
      .send({
        patientId: b.id,
        providerId: await userId(DR_MEHTA),
        startsAt: DateTime.fromISO(t).minus({ minutes: 15 }).toISO(),
        endsAt: DateTime.fromISO(t).plus({ minutes: 15 }).toISO(),
      });
    expect(overlap.status).toBe(409);
    // Same patient, same time, different doctor -> patient conflict.
    const raoSlot = at(await freeDate(3, 'Asia/Kolkata'), '11:00', 'Asia/Kolkata');
    expect((await book(a.id, raoSlot)).status).toBe(201);
    const twice = await book(a.id, raoSlot, DR_RAO);
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('PATIENT_DOUBLE_BOOKED');
  });

  it('CAPSTONE: 12 simultaneous requests for one slot produce exactly one appointment', async () => {
    const patients = await Promise.all(Array.from({ length: 12 }, () => newPatient()));
    const t = at(await freeDate(4, 'Asia/Kolkata'), '12:00', 'Asia/Kolkata');
    const mehta = await userId(DR_MEHTA);
    const auth = await bearer(RECEPTION);
    const results = await Promise.all(
      patients.map((p) => api().post(url).set(auth).send({ patientId: p.id, providerId: mehta, startsAt: t })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(11);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM appointments WHERE provider_id = $1 AND starts_at = $2 AND status = 'booked'`,
      [mehta, t],
    );
    expect(rows[0].n).toBe(1);
  });

  it('the database itself refuses an overlap even if the service checks are bypassed', async () => {
    const [a, b] = [await newPatient(), await newPatient()];
    const t = at(await freeDate(5, 'Asia/Kolkata'), '09:30', 'Asia/Kolkata');
    expect((await book(a.id, t)).status).toBe(201);
    const mehta = await userId(DR_MEHTA);
    const dept = (await pool.query(`SELECT id FROM departments WHERE code = 'GEN'`)).rows[0].id;
    await expect(
      pool.query(
        `INSERT INTO appointments (patient_id, provider_id, department_id, starts_at, ends_at, timezone) VALUES ($1,$2,$3,$4,$4::timestamptz + interval '15 minutes','Asia/Kolkata')`,
        [b.id, mehta, dept, t],
      ),
    ).rejects.toMatchObject({ code: '23P01', constraint: 'appointments_no_provider_overlap' });
  });

  it('an Idempotency-Key replay returns the first booking instead of a conflict', async () => {
    const p = await newPatient();
    const body = {
      patientId: p.id,
      providerId: await userId(DR_MEHTA),
      startsAt: at(await freeDate(5, 'Asia/Kolkata'), '14:00', 'Asia/Kolkata'),
    };
    const k = key();
    const first = await api()
      .post(url)
      .set(await bearer(RECEPTION))
      .set('Idempotency-Key', k)
      .send(body);
    const again = await api()
      .post(url)
      .set(await bearer(RECEPTION))
      .set('Idempotency-Key', k)
      .send(body);
    expect(first.status).toBe(201);
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.body.data.id);
  });

  it('patients can book only for themselves; other roles cannot book', async () => {
    const meera = await patientOf(MEERA);
    const t = at(await freeDate(5, 'Asia/Kolkata'), '15:30', 'Asia/Kolkata');
    const res = await api()
      .post(url)
      .set(await bearer(ASHA))
      .send({ patientId: meera.id, providerId: await userId(DR_MEHTA), startsAt: t });
    expect(res.status).toBe(404); // indistinguishable from a missing patient
    const own = await api()
      .post(url)
      .set(await bearer(ASHA))
      .send({ patientId: (await patientOf(ASHA)).id, providerId: await userId(DR_MEHTA), startsAt: t });
    expect(own.status).toBe(201);
    const lab = await api()
      .post(url)
      .set(await bearer(LAB))
      .send({ patientId: meera.id, providerId: await userId(DR_MEHTA), startsAt: t });
    expect(lab.status).toBe(403);
  });
});

describe('cancellation, rescheduling and check-in', () => {
  it('patients cannot cancel inside the cut-off; reception can', async () => {
    const asha = await patientOf(ASHA);
    const res = await api()
      .post(url)
      .set(await bearer(RECEPTION))
      .send({
        patientId: asha.id,
        providerId: await userId(DR_MEHTA),
        startsAt: at(await freeDate(1, 'Asia/Kolkata'), '16:00', 'Asia/Kolkata'),
      });
    expect(res.status).toBe(201);
    await pool.query(
      `UPDATE appointments SET starts_at = now() + interval '1 hour', ends_at = now() + interval '75 minutes' WHERE id = $1`,
      [res.body.data.id],
    );
    const late = await api()
      .post(`${url}/${res.body.data.id}/cancel`)
      .set(await bearer(ASHA))
      .send({ reason: 'Feeling better' });
    expect(late.status).toBe(422);
    expect(late.body.error.code).toBe('CANCELLATION_WINDOW_PASSED');
    const ok = await api()
      .post(`${url}/${res.body.data.id}/cancel`)
      .set(await bearer(RECEPTION))
      .send({ reason: 'Patient phoned' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.status).toBe('cancelled');
    const again = await api()
      .post(`${url}/${res.body.data.id}/cancel`)
      .set(await bearer(RECEPTION))
      .send({ reason: 'twice' });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
    const history = await api()
      .get(`${url}/${res.body.data.id}/history`)
      .set(await bearer(RECEPTION));
    expect(history.body.data.map((h: { to_status: string }) => h.to_status)).toEqual(['booked', 'cancelled']);
  });

  it('rescheduling is atomic: if the new time is taken the original booking is kept', async () => {
    const [a, b] = [await newPatient(), await newPatient()];
    const w = await freeDate(2);
    const original = await book(a.id, at(w, '09:00'));
    const taken = at(w, '09:15');
    expect((await book(b.id, taken)).status).toBe(201);
    const fail = await api()
      .post(`${url}/${original.body.data.id}/reschedule`)
      .set(await bearer(RECEPTION))
      .send({ startsAt: taken });
    expect(fail.status).toBe(409);
    const still = await api()
      .get(`${url}/${original.body.data.id}`)
      .set(await bearer(RECEPTION));
    expect(still.body.data.status).toBe('booked');
    const ok = await api()
      .post(`${url}/${original.body.data.id}/reschedule`)
      .set(await bearer(RECEPTION))
      .send({ startsAt: at(w, '09:30') });
    expect(ok.status).toBe(201);
    const old = await api()
      .get(`${url}/${original.body.data.id}`)
      .set(await bearer(RECEPTION));
    expect(old.body.data.status).toBe('cancelled');
  });

  it('check-in only near the appointment time; no-show only after it started', async () => {
    const p = await newPatient();
    const res = await book(p.id, at(await freeDate(6, 'Asia/Kolkata'), '10:00', 'Asia/Kolkata'));
    const id = res.body.data.id;
    const early = await api()
      .post(`${url}/${id}/check-in`)
      .set(await bearer(RECEPTION));
    expect(early.body.error.code).toBe('CHECK_IN_WINDOW');
    const tooEarly = await api()
      .post(`${url}/${id}/no-show`)
      .set(await bearer(RECEPTION));
    expect(tooEarly.body.error.code).toBe('TOO_EARLY_FOR_NO_SHOW');
    await makeCurrent(id);
    const ci = await api()
      .post(`${url}/${id}/check-in`)
      .set(await bearer(RECEPTION));
    expect(ci.status).toBe(200);
    expect(ci.body.data.status).toBe('checked_in');
  });

  it('lists are scoped by role', async () => {
    const asha = await api()
      .get(`${url}?order=desc&limit=100`)
      .set(await bearer(ASHA));
    const ashaId = (await patientOf(ASHA)).id;
    expect(asha.body.data.every((a: { patientId: string }) => a.patientId === ashaId)).toBe(true);
    const mehta = await api()
      .get(`${url}?limit=100`)
      .set(await bearer(DR_MEHTA));
    const mehtaId = await userId(DR_MEHTA);
    expect(mehta.body.data.every((a: { providerId: string }) => a.providerId === mehtaId)).toBe(true);
    expect(
      (
        await api()
          .get(url)
          .set(await bearer(LAB))
      ).status,
    ).toBe(403);
    const paged = await api()
      .get(`${url}?limit=2`)
      .set(await bearer(RECEPTION));
    expect(paged.body.data).toHaveLength(2);
    const next = await api()
      .get(`${url}?limit=2&cursor=${paged.body.page.nextCursor}`)
      .set(await bearer(RECEPTION));
    expect(next.body.data[0].id).not.toBe(paged.body.data[1].id);
  });
});

describe('waiting list', () => {
  it('a cancelled slot is offered to the longest-waiting patient, who can accept it', async () => {
    const [holder, waiting, later] = [await newPatient(), await newPatient(), await newPatient()];
    const day = await freeDate(2);
    const t = at(day, '11:30');

    const gen = (await pool.query(`SELECT id FROM departments WHERE code = 'GEN'`)).rows[0].id;
    const appt = await book(holder.id, t);
    for (const p of [waiting, later]) {
      const w = await api()
        .post('/api/v1/waitlist')
        .set(await bearer(RECEPTION))
        .send({ patientId: p.id, departmentId: gen, earliestDate: day, latestDate: day });
      expect(w.status).toBe(201);
    }
    const dup = await api()
      .post('/api/v1/waitlist')
      .set(await bearer(RECEPTION))
      .send({ patientId: waiting.id, departmentId: gen, earliestDate: day, latestDate: day });
    expect(dup.status).toBe(409);

    await api()
      .post(`${url}/${appt.body.data.id}/cancel`)
      .set(await bearer(RECEPTION))
      .send({ reason: 'Patient unwell' });
    await drainOutbox();
    await drainOutbox(); // running the jobs twice must not offer the slot twice
    const entries = (
      await pool.query(`SELECT patient_id, status FROM waitlist_entries WHERE patient_id = ANY($1)`, [[waiting.id, later.id]])
    ).rows;
    expect(entries.find((e) => e.patient_id === waiting.id)!.status).toBe('offered');
    expect(entries.find((e) => e.patient_id === later.id)!.status).toBe('waiting');
    const offer = (await pool.query(`SELECT id FROM waitlist_entries WHERE patient_id = $1`, [waiting.id])).rows[0].id;
    const accepted = await api()
      .post(`/api/v1/waitlist/${offer}/accept`)
      .set(await bearer(RECEPTION));
    expect(accepted.status).toBe(201);
    expect(accepted.body.data.patientId).toBe(waiting.id);
    expect(new Date(accepted.body.data.startsAt).toISOString()).toBe(new Date(t).toISOString());
  });

  it('expired offers move on to the next patient', async () => {
    const { expireWaitlistOffers } = await import('../../src/modules/appointments/service.js');
    const [holder, first, second] = [await newPatient(), await newPatient(), await newPatient()];
    const day = await freeDate(5);
    const t = at(day, '12:30');

    const gen = (await pool.query(`SELECT id FROM departments WHERE code = 'GEN'`)).rows[0].id;
    const appt = await book(holder.id, t);
    for (const p of [first, second])
      await api()
        .post('/api/v1/waitlist')
        .set(await bearer(RECEPTION))
        .send({ patientId: p.id, departmentId: gen, earliestDate: day, latestDate: day });
    await api()
      .post(`${url}/${appt.body.data.id}/cancel`)
      .set(await bearer(RECEPTION))
      .send({ reason: 'Clinic change' });
    await drainOutbox();
    await pool.query(`UPDATE waitlist_entries SET offer_expires_at = now() - interval '1 minute' WHERE patient_id = $1`, [first.id]);
    expect(await expireWaitlistOffers()).toBeGreaterThanOrEqual(1);
    const rows = (await pool.query(`SELECT patient_id, status FROM waitlist_entries WHERE patient_id = ANY($1)`, [[first.id, second.id]]))
      .rows;
    expect(rows.find((r) => r.patient_id === first.id)!.status).toBe('expired');
    expect(rows.find((r) => r.patient_id === second.id)!.status).toBe('offered');
  });
});
