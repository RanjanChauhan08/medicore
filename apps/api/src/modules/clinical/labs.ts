/**
 * Lab workflow: order -> collect (label scanned) -> in progress -> resulted -> verified, with amendments.
 *
 * Wrong-patient protection (incident drill "incorrect lab result association"):
 *  1. a result must quote the specimen's accession number AND the patient's MRN, both checked against the order;
 *  2. lab_results has a composite foreign key (lab_order_id, patient_id) -> lab_orders(id, patient_id);
 *  3. results are immutable; a correction is a new row that supersedes the old one, with a reason.
 */
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess, ACTIVE_CARE_TEAM } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { requireConsent } from '../../lib/consent.js';
import type { Actor } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { emit } from '../../lib/outbox.js';
import { LAB_ORDER, assertTransition } from '../../lib/state.js';
import { encounterFor, requireActive } from './encounters.js';

export interface LabTest {
  code: string;
  name: string;
  unit: string;
  alt_unit: string | null;
  alt_factor: string | null;
  ref_low: string | null;
  ref_high: string | null;
  critical_low: string | null;
  critical_high: string | null;
  plausible_low: string;
  plausible_high: string;
}

export type Flag = 'normal' | 'low' | 'high' | 'critical_low' | 'critical_high';

const n = (v: string | null) => (v === null ? null : Number(v));

/** Converts to the test's canonical unit and flags the value. Pure; unit-tested. */
export function interpretResult(t: LabTest, value: number, unit: string): { value: number; unit: string; flag: Flag } {
  if (!Number.isFinite(value))
    throw new AppError(400, 'VALIDATION_ERROR', 'The result must be a number.', { fields: { value: ['Enter a number.'] } });
  let v: number;
  if (unit === t.unit) v = value;
  else if (t.alt_unit && unit === t.alt_unit) v = Math.round(value * Number(t.alt_factor) * 1000) / 1000;
  else
    throw new AppError(422, 'UNIT_NOT_ACCEPTED', `${t.name} must be reported in ${t.unit}${t.alt_unit ? ` or ${t.alt_unit}` : ''}.`, {
      acceptedUnits: [t.unit, t.alt_unit].filter(Boolean),
    });
  if (v < Number(t.plausible_low) || v > Number(t.plausible_high))
    throw new AppError(422, 'IMPLAUSIBLE_VALUE', `${v} ${t.unit} is outside the possible range for ${t.name}. Check the value and unit.`, {
      plausibleRange: [Number(t.plausible_low), Number(t.plausible_high)],
    });
  let flag: Flag = 'normal';
  if (n(t.critical_low) !== null && v < n(t.critical_low)!) flag = 'critical_low';
  else if (n(t.critical_high) !== null && v > n(t.critical_high)!) flag = 'critical_high';
  else if (n(t.ref_low) !== null && v < n(t.ref_low)!) flag = 'low';
  else if (n(t.ref_high) !== null && v > n(t.ref_high)!) flag = 'high';
  return { value: v, unit: t.unit, flag };
}

const ORDER_SELECT = `SELECT lo.*, t.name AS test_name, t.specimen, t.unit AS test_unit, p.mrn, p.given_name || ' ' || p.family_name AS patient_name,
    p.date_of_birth, u.full_name AS ordered_by_name,
    lr.id AS result_id, lr.value, lr.unit AS result_unit, lr.flag, lr.ref_low, lr.ref_high, lr.created_at AS result_entered_at
  FROM lab_orders lo JOIN lab_tests t ON t.code = lo.test_code JOIN patients p ON p.id = lo.patient_id JOIN users u ON u.id = lo.ordered_by
  LEFT JOIN lab_results lr ON lr.lab_order_id = lo.id AND lr.is_current`;

async function orderFor(actor: Actor, id: string, resource: string, db: Db = pool, lock = false) {
  const { rows } = await pool.query<{ patient_id: string }>('SELECT patient_id FROM lab_orders WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Lab order');
  await requirePatientAccess(actor, rows[0].patient_id, 'lab', resource);
  const r = await db.query(`SELECT * FROM lab_orders WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  return r.rows[0];
}

async function move(
  db: Db,
  actor: Actor,
  o: { id: string; status: string; patient_id: string },
  to: string,
  extra = '',
  params: unknown[] = [],
) {
  assertTransition(LAB_ORDER, 'lab order', o.status, to);
  const res = await db.query(
    `UPDATE lab_orders SET status = $2, version = version + 1, updated_at = now() ${extra} WHERE id = $1 AND status = $3 RETURNING *`,
    [o.id, to, o.status, ...params],
  );
  if (!res.rowCount) throw new AppError(409, 'CONCURRENT_UPDATE', 'The order was changed at the same time. Reload and try again.');
  await recordAudit(db, actor, {
    action: `lab.${to}`,
    entityType: 'lab_order',
    entityId: o.id,
    patientId: o.patient_id,
    before: { status: o.status },
    after: { status: to },
  });
  return res.rows[0];
}

export const labService = {
  catalogue: async () =>
    (
      await pool.query(
        'SELECT code, name, loinc, specimen, unit, alt_unit, ref_low, ref_high, turnaround_hours FROM lab_tests ORDER BY name',
      )
    ).rows,

  async order(actor: Actor, encounterId: string, o: { testCode: string; priority: string; clinicalNote?: string }) {
    return withTransaction(async (db) => {
      const e = await encounterFor(actor, encounterId, 'lab.order', db, true);
      requireActive(e);
      await requireConsent(db, e.patient_id, 'treatment');
      const t = await db.query('SELECT 1 FROM lab_tests WHERE code = $1', [o.testCode]);
      if (!t.rowCount) throw new AppError(422, 'UNKNOWN_TEST', 'This test is not in the lab catalogue.');
      const { rows } = await db.query(
        `INSERT INTO lab_orders (encounter_id, patient_id, ordered_by, test_code, priority, clinical_note) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [encounterId, e.patient_id, actor.actorId, o.testCode, o.priority, o.clinicalNote ?? null],
      );
      await recordAudit(db, actor, {
        action: 'lab.ordered',
        entityType: 'lab_order',
        entityId: rows[0].id,
        patientId: e.patient_id,
        after: o,
      });
      return rows[0];
    });
  },

  /** Worklists: the lab sees all open orders; nurses their department and care-team patients; doctors their own orders. */
  async worklist(actor: Actor, q: { status?: string; limit: number }) {
    const params: unknown[] = [actor.actorId, q.status ? q.status.split(',') : null, q.limit];
    let scope: string;
    if (actor.role === 'lab_technician') scope = '$1::uuid IS NOT NULL';
    else if (actor.role === 'doctor') scope = 'lo.ordered_by = $1';
    else if (actor.role === 'nurse')
      scope = `(${ACTIVE_CARE_TEAM('lo.patient_id', '$1')} OR EXISTS (SELECT 1 FROM encounters e JOIN staff_profiles sp ON sp.department_id = e.department_id
                 WHERE e.id = lo.encounter_id AND sp.user_id = $1))`;
    else throw forbidden();
    const { rows } = await pool.query(
      `${ORDER_SELECT} WHERE ${scope} AND ($2::text[] IS NULL OR lo.status = ANY($2))
        ORDER BY CASE lo.priority WHEN 'stat' THEN 0 WHEN 'urgent' THEN 1 ELSE 2 END, lo.created_at LIMIT $3`,
      params,
    );
    return rows;
  },

  async get(actor: Actor, id: string) {
    const o = await orderFor(actor, id, 'lab.order.read');
    if (actor.role === 'patient' && o.status !== 'verified') throw notFound('Lab order');
    const [{ rows }, history] = await Promise.all([
      pool.query(`${ORDER_SELECT} WHERE lo.id = $1`, [id]),
      pool.query(
        `SELECT r.id, r.value, r.unit, r.entered_value, r.entered_unit, r.flag, r.is_current, r.amend_reason, r.created_at, u.full_name AS entered_by_name
           FROM lab_results r JOIN users u ON u.id = r.entered_by WHERE r.lab_order_id = $1 ORDER BY r.created_at`,
        [id],
      ),
    ]);
    return { ...rows[0], results: history.rows };
  },

  /** Collection: the label on the tube is scanned, and must match the order. */
  async collect(actor: Actor, id: string, accessionNumber: string) {
    return withTransaction(async (db) => {
      const o = await orderFor(actor, id, 'lab.collect', db, true);
      if (o.accession_number !== accessionNumber)
        throw new AppError(422, 'SPECIMEN_MISMATCH', 'The specimen label does not match this order.');
      return move(db, actor, o, 'collected', ', collected_at = now(), collected_by = $4', [actor.actorId]);
    });
  },

  async start(actor: Actor, id: string) {
    return withTransaction(async (db) => move(db, actor, await orderFor(actor, id, 'lab.start', db, true), 'in_progress'));
  },

  async result(actor: Actor, id: string, r: { accessionNumber: string; patientMrn: string; value: number; unit: string }) {
    const o = await orderFor(actor, id, 'lab.result');
    const { rows: p } = await pool.query<{ mrn: string }>('SELECT mrn FROM patients WHERE id = $1', [o.patient_id]);
    if (o.accession_number !== r.accessionNumber || p[0]?.mrn !== r.patientMrn.toUpperCase()) {
      // Recorded outside any transaction so the attempt is kept even though the request fails.
      await recordAudit(pool, actor, {
        action: 'lab.specimen_mismatch',
        entityType: 'lab_order',
        entityId: id,
        patientId: o.patient_id,
        after: { accessionMatches: o.accession_number === r.accessionNumber, mrnMatches: p[0]?.mrn === r.patientMrn.toUpperCase() },
      });
      throw new AppError(
        422,
        'SPECIMEN_MISMATCH',
        'The accession number or MRN does not match this order. The result was NOT saved. Re-check the specimen label.',
      );
    }
    return withTransaction(async (db) => {
      const locked = (await db.query('SELECT * FROM lab_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
      if (locked.status !== 'in_progress')
        throw new AppError(409, 'INVALID_TRANSITION', `Results can only be entered for orders in progress (this one is ${locked.status}).`);
      const t = (await db.query<LabTest>('SELECT * FROM lab_tests WHERE code = $1', [locked.test_code])).rows[0]!;
      const out = interpretResult(t, r.value, r.unit);
      const { rows } = await db.query(
        `INSERT INTO lab_results (lab_order_id, patient_id, value, unit, entered_value, entered_unit, ref_low, ref_high, flag, entered_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [id, locked.patient_id, out.value, out.unit, r.value, r.unit, t.ref_low, t.ref_high, out.flag, actor.actorId],
      );
      await move(db, actor, locked, 'resulted', ', resulted_at = now()');
      await emit(db, 'lab.resulted', { labOrderId: id, flag: out.flag });
      return rows[0];
    });
  },

  /** Corrections never overwrite: the new result supersedes the old one and needs re-verification. */
  async amend(actor: Actor, id: string, r: { value: number; unit: string; reason: string }) {
    return withTransaction(async (db) => {
      const o = await orderFor(actor, id, 'lab.amend', db, true);
      if (!['resulted', 'verified'].includes(o.status))
        throw new AppError(409, 'INVALID_TRANSITION', 'Only resulted or verified orders can be amended.');
      const t = (await db.query<LabTest>('SELECT * FROM lab_tests WHERE code = $1', [o.test_code])).rows[0]!;
      const out = interpretResult(t, r.value, r.unit);
      const { rows: old } = await db.query(
        'UPDATE lab_results SET is_current = false WHERE lab_order_id = $1 AND is_current RETURNING id, value',
        [id],
      );
      const { rows } = await db.query(
        `INSERT INTO lab_results (lab_order_id, patient_id, value, unit, entered_value, entered_unit, ref_low, ref_high, flag, entered_by, supersedes, amend_reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          id,
          o.patient_id,
          out.value,
          out.unit,
          r.value,
          r.unit,
          t.ref_low,
          t.ref_high,
          out.flag,
          actor.actorId,
          old[0]?.id ?? null,
          r.reason,
        ],
      );
      await move(db, actor, o, 'resulted', ', verified_at = NULL, verified_by = NULL');
      await recordAudit(db, actor, {
        action: 'lab.amended',
        entityType: 'lab_result',
        entityId: rows[0].id,
        patientId: o.patient_id,
        before: { value: old[0]?.value },
        after: { value: out.value, reason: r.reason },
      });
      await emit(db, 'lab.resulted', { labOrderId: id, flag: out.flag, amended: true });
      return rows[0];
    });
  },

  async verify(actor: Actor, id: string) {
    return withTransaction(async (db) => {
      const o = await orderFor(actor, id, 'lab.verify', db, true);
      const row = await move(db, actor, o, 'verified', ', verified_at = now(), verified_by = $4', [actor.actorId]);
      const { notifyPatient } = await import('../appointments/service.js');
      await notifyPatient(
        db,
        o.patient_id,
        'lab.available',
        'A test result is available',
        'A new test result is available. Sign in to MediCore to view it.',
        `lab-verified:${id}:${row.version}`,
      );
      return row;
    });
  },

  async cancel(actor: Actor, id: string, reason: string) {
    return withTransaction(async (db) => {
      const o = await orderFor(actor, id, 'lab.cancel', db, true);
      return move(db, actor, o, 'cancelled', ', cancel_reason = $4', [reason]);
    });
  },

  async resultsForPatient(actor: Actor, patientId: string) {
    await requirePatientAccess(actor, patientId, 'lab', 'patient.lab_results');
    const { rows } = await pool.query(
      `${ORDER_SELECT} WHERE lo.patient_id = $1 ${actor.role === 'patient' ? "AND lo.status = 'verified'" : ''} ORDER BY lo.created_at DESC LIMIT 100`,
      [patientId],
    );
    return rows;
  },
};
