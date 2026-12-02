/**
 * Prescriptions (medication orders) with server-side safety checks against the synthetic formulary:
 * known medicine, matching unit and route, single and daily dose limits, allergy class, duplicate
 * therapy, an active encounter and treatment consent. This is input validation, not clinical advice.
 */
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { requireConsent } from '../../lib/consent.js';
import type { Actor } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { PRESCRIPTION, assertTransition } from '../../lib/state.js';
import { encounterFor, requireActive } from './encounters.js';

export interface PrescriptionInput {
  medicationCode: string;
  dose: number;
  unit: string;
  route: string;
  frequencyPerDay: number;
  durationDays: number;
  instructions?: string;
  allergyOverrideReason?: string;
}

interface Medication {
  code: string;
  name: string;
  unit: string;
  routes: string[];
  min_single_dose: string;
  max_single_dose: string;
  max_daily_dose: string;
  allergy_class: string | null;
}

/** Pure validation, exported for unit tests. Returns the first problem found, or null. */
export function checkPrescription(m: Medication | undefined, p: PrescriptionInput): AppError | null {
  if (!m) return new AppError(422, 'UNKNOWN_MEDICATION', 'This medicine is not in the formulary.');
  if (p.unit !== m.unit)
    return new AppError(422, 'UNIT_MISMATCH', `${m.name} is prescribed in ${m.unit}, not ${p.unit}.`, { expectedUnit: m.unit });
  if (!m.routes.includes(p.route))
    return new AppError(422, 'INVALID_ROUTE', `${m.name} cannot be given by the ${p.route} route.`, { allowedRoutes: m.routes });
  const min = Number(m.min_single_dose);
  const max = Number(m.max_single_dose);
  if (p.dose < min || p.dose > max)
    return new AppError(422, 'DOSE_OUT_OF_RANGE', `A single dose of ${m.name} must be between ${min} and ${max} ${m.unit}.`, { min, max });
  const daily = Math.round(p.dose * p.frequencyPerDay * 1000) / 1000;
  if (daily > Number(m.max_daily_dose))
    return new AppError(
      422,
      'DAILY_DOSE_EXCEEDED',
      `${daily} ${m.unit} a day exceeds the ${Number(m.max_daily_dose)} ${m.unit} daily limit for ${m.name}.`,
      {
        dailyDose: daily,
        maxDaily: Number(m.max_daily_dose),
      },
    );
  return null;
}

async function loadOrder(actor: Actor, id: string, db: Db) {
  const { rows } = await pool.query<{ patient_id: string }>('SELECT patient_id FROM medication_orders WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Prescription');
  await requirePatientAccess(actor, rows[0].patient_id, 'clinical', 'prescription');
  const r = await db.query('SELECT * FROM medication_orders WHERE id = $1 FOR UPDATE', [id]);
  return r.rows[0];
}

export const prescriptionService = {
  formulary: async () =>
    (
      await pool.query(
        'SELECT code, name, form, unit, routes, min_single_dose, max_single_dose, max_daily_dose FROM medications ORDER BY name',
      )
    ).rows,

  async create(actor: Actor, encounterId: string, p: PrescriptionInput) {
    return withTransaction(async (db) => {
      const e = await encounterFor(actor, encounterId, 'prescription.create', db, true);
      requireActive(e);
      if (e.provider_id !== actor.actorId) throw forbidden('Only the treating doctor can prescribe in this encounter.');
      await requireConsent(db, e.patient_id, 'treatment');
      const { rows: meds } = await db.query<Medication>('SELECT * FROM medications WHERE code = $1', [p.medicationCode]);
      const problem = checkPrescription(meds[0], p);
      if (problem) throw problem;
      const med = meds[0]!;
      if (med.allergy_class) {
        const allergy = await db.query<{ substance: string }>(
          `SELECT substance FROM allergies WHERE patient_id = $1 AND (lower(substance) = lower($2) OR lower(substance) = lower($3))`,
          [e.patient_id, med.allergy_class, med.name],
        );
        if (allergy.rows[0] && !p.allergyOverrideReason)
          throw new AppError(422, 'ALLERGY_CONFLICT', `The patient has a recorded allergy to ${allergy.rows[0].substance}.`, {
            allergy: allergy.rows[0].substance,
          });
      }
      const dup = await db.query(
        `SELECT 1 FROM medication_orders WHERE patient_id = $1 AND medication_code = $2 AND status IN ('draft', 'active')`,
        [e.patient_id, p.medicationCode],
      );
      if (dup.rowCount) throw new AppError(409, 'DUPLICATE_THERAPY', `${med.name} is already prescribed for this patient.`);
      const { rows } = await db.query(
        `INSERT INTO medication_orders (encounter_id, patient_id, prescriber_id, medication_code, dose, unit, route, frequency_per_day, duration_days, instructions)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [
          encounterId,
          e.patient_id,
          actor.actorId,
          p.medicationCode,
          p.dose,
          p.unit,
          p.route,
          p.frequencyPerDay,
          p.durationDays,
          p.instructions ?? null,
        ],
      );
      await recordAudit(db, actor, {
        action: 'prescription.created',
        entityType: 'medication_order',
        entityId: rows[0].id,
        patientId: e.patient_id,
        after: {
          medicationCode: p.medicationCode,
          dose: p.dose,
          unit: p.unit,
          frequencyPerDay: p.frequencyPerDay,
          allergyOverrideReason: p.allergyOverrideReason,
        },
      });
      return { ...rows[0], medication_name: med.name };
    });
  },

  async transition(actor: Actor, id: string, to: 'active' | 'completed' | 'cancelled', reason?: string) {
    return withTransaction(async (db) => {
      const o = await loadOrder(actor, id, db);
      if (o.prescriber_id !== actor.actorId) throw forbidden('Only the prescriber can change this prescription.');
      assertTransition(PRESCRIPTION, 'prescription', o.status, to);
      if (to === 'cancelled' && !reason)
        throw new AppError(400, 'VALIDATION_ERROR', 'Give a reason for cancelling.', { fields: { reason: ['Required.'] } });
      const { rows } = await db.query(
        `UPDATE medication_orders SET status = $2, signed_at = CASE WHEN $2 = 'active' THEN now() ELSE signed_at END,
                cancel_reason = coalesce($3, cancel_reason), version = version + 1, updated_at = now() WHERE id = $1 AND status = $4 RETURNING *`,
        [id, to, reason ?? null, o.status],
      );
      await recordAudit(db, actor, {
        action: `prescription.${to === 'active' ? 'signed' : to}`,
        entityType: 'medication_order',
        entityId: id,
        patientId: o.patient_id,
        before: { status: o.status },
        after: { status: to, reason },
      });
      return rows[0];
    });
  },

  async listForPatient(actor: Actor, patientId: string) {
    await requirePatientAccess(actor, patientId, 'clinical', 'patient.prescriptions');
    const { rows } = await pool.query(
      `SELECT mo.*, m.name AS medication_name, u.full_name AS prescriber_name FROM medication_orders mo JOIN medications m ON m.code = mo.medication_code
         JOIN users u ON u.id = mo.prescriber_id WHERE mo.patient_id = $1 ${actor.role === 'patient' ? "AND mo.status <> 'draft'" : ''} ORDER BY mo.created_at DESC LIMIT 100`,
      [patientId],
    );
    return rows;
  },
};
