/** Encounter lifecycle (start from a checked-in appointment, document, finish) and diagnoses. */
import type pg from 'pg';
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { requireConsent } from '../../lib/consent.js';
import type { Actor } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { APPOINTMENT, ENCOUNTER, assertTransition, assertVersion } from '../../lib/state.js';

export interface Vitals {
  systolic?: number;
  diastolic?: number;
  heartRate?: number;
  respiratoryRate?: number;
  temperatureC?: number;
  spo2?: number;
  weightKg?: number;
  heightCm?: number;
}

export async function loadEncounter(db: Db, id: string, lock = false) {
  const { rows } = await db.query(`SELECT * FROM encounters WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw notFound('Encounter');
  return rows[0];
}

/** Loads an encounter the actor may work on (clinical access to its patient), else 404. */
export async function encounterFor(actor: Actor, id: string, resource: string, db: Db = pool, lock = false) {
  const { rows } = await pool.query<{ patient_id: string }>('SELECT patient_id FROM encounters WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Encounter');
  await requirePatientAccess(actor, rows[0].patient_id, 'clinical', resource);
  return loadEncounter(db, id, lock);
}

export function requireActive(e: { status: string }) {
  if (e.status !== 'in_progress')
    throw new AppError(409, 'ENCOUNTER_NOT_ACTIVE', 'This encounter is not in progress, so it cannot be changed.');
}

const view = (e: Record<string, unknown>) => ({
  id: e.id,
  appointmentId: e.appointment_id,
  patientId: e.patient_id,
  providerId: e.provider_id,
  providerName: e.provider_name,
  departmentId: e.department_id,
  status: e.status,
  startedAt: e.started_at,
  endedAt: e.ended_at,
  chiefComplaint: e.chief_complaint,
  clinicalNotes: e.clinical_notes,
  vitals: e.vitals,
  version: e.version,
});

export const encounterService = {
  /** Doctor starts the visit: the appointment must be checked in and the patient must consent to treatment. */
  async start(actor: Actor, appointmentId: string, chiefComplaint?: string) {
    return withTransaction(async (db) => {
      const { rows } = await db.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [appointmentId]);
      const a = rows[0];
      if (!a || a.provider_id !== actor.actorId) throw notFound('Appointment');
      await requirePatientAccess(actor, a.patient_id, 'clinical', 'encounter.start');
      assertTransition(APPOINTMENT, 'appointment', a.status, 'in_progress');
      await requireConsent(db, a.patient_id, 'treatment');
      const { rows: e } = await db.query(
        `INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, chief_complaint) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [a.id, a.patient_id, actor.actorId, a.department_id, chiefComplaint ?? a.reason ?? null],
      );
      await db.query(`UPDATE appointments SET status = 'in_progress', version = version + 1, updated_at = now() WHERE id = $1`, [a.id]);
      await db.query('INSERT INTO appointment_events (appointment_id, from_status, to_status, actor_id) VALUES ($1, $2, $3, $4)', [
        a.id,
        a.status,
        'in_progress',
        actor.actorId,
      ]);
      await recordAudit(db, actor, {
        action: 'encounter.started',
        entityType: 'encounter',
        entityId: e[0].id,
        patientId: a.patient_id,
        after: { appointmentId },
      });
      return view(e[0]);
    });
  },

  async get(actor: Actor, id: string) {
    const e = await encounterFor(actor, id, 'encounter.read');
    const self = actor.role === 'patient';
    if (self && e.status !== 'finished') throw notFound('Encounter');
    const [diag, meds, labs, provider] = await Promise.all([
      pool.query(
        `SELECT id, code, description, kind, created_at FROM diagnoses WHERE encounter_id = $1 ${self ? "AND kind = 'confirmed'" : ''} ORDER BY created_at`,
        [id],
      ),
      pool.query(
        `SELECT mo.*, m.name AS medication_name FROM medication_orders mo JOIN medications m ON m.code = mo.medication_code
          WHERE mo.encounter_id = $1 ${self ? "AND mo.status <> 'draft'" : ''} ORDER BY mo.created_at`,
        [id],
      ),
      pool.query(
        `SELECT lo.id, lo.test_code, t.name AS test_name, lo.priority, lo.status, lo.accession_number, lo.created_at
           FROM lab_orders lo JOIN lab_tests t ON t.code = lo.test_code WHERE lo.encounter_id = $1 ORDER BY lo.created_at`,
        [id],
      ),
      pool.query('SELECT full_name FROM users WHERE id = $1', [e.provider_id]),
    ]);
    return {
      ...view({ ...e, provider_name: provider.rows[0]?.full_name }),
      diagnoses: diag.rows,
      prescriptions: meds.rows,
      labOrders: labs.rows,
    };
  },

  async listForPatient(actor: Actor, patientId: string) {
    await requirePatientAccess(actor, patientId, 'clinical', 'patient.encounters');
    const { rows } = await pool.query(
      `SELECT e.*, u.full_name AS provider_name, d.name AS department_name FROM encounters e JOIN users u ON u.id = e.provider_id JOIN departments d ON d.id = e.department_id
        WHERE e.patient_id = $1 ${actor.role === 'patient' ? "AND e.status = 'finished'" : ''} ORDER BY e.started_at DESC LIMIT 100`,
      [patientId],
    );
    return rows.map((r) => ({ ...view(r), departmentName: r.department_name }));
  },

  /** Notes belong to the treating doctor; nurses and doctors on the care team may record vitals. */
  async update(actor: Actor, id: string, changes: { chiefComplaint?: string; clinicalNotes?: string; vitals?: Vitals }, ifMatch?: string) {
    return withTransaction(async (db) => {
      const e = await encounterFor(actor, id, 'encounter.update', db, true);
      requireActive(e);
      assertVersion(ifMatch, e.version);
      if ((changes.chiefComplaint !== undefined || changes.clinicalNotes !== undefined) && e.provider_id !== actor.actorId)
        throw forbidden('Only the treating doctor can edit the clinical notes.');
      const vitals = changes.vitals
        ? { ...e.vitals, ...changes.vitals, recordedAt: new Date().toISOString(), recordedBy: actor.actorId }
        : e.vitals;
      const { rows } = await db.query(
        `UPDATE encounters SET chief_complaint = coalesce($2, chief_complaint), clinical_notes = coalesce($3, clinical_notes), vitals = $4,
                version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [id, changes.chiefComplaint ?? null, changes.clinicalNotes ?? null, JSON.stringify(vitals)],
      );
      // The audit records WHAT changed, not the note text itself (the note stays in the record only).
      await recordAudit(db, actor, {
        action: 'encounter.updated',
        entityType: 'encounter',
        entityId: id,
        patientId: e.patient_id,
        after: { fields: Object.keys(changes), version: rows[0].version },
      });
      return view(rows[0]);
    });
  },

  async finish(actor: Actor, id: string) {
    return withTransaction(async (db) => {
      const e = await encounterFor(actor, id, 'encounter.finish', db, true);
      if (e.provider_id !== actor.actorId) throw forbidden('Only the treating doctor can finish the encounter.');
      assertTransition(ENCOUNTER, 'encounter', e.status, 'finished');
      const drafts = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM medication_orders WHERE encounter_id = $1 AND status = 'draft'`,
        [id],
      );
      if (drafts.rows[0]!.n > 0)
        throw new AppError(422, 'UNSIGNED_PRESCRIPTIONS', 'Sign or cancel the draft prescriptions before finishing the encounter.', {
          drafts: drafts.rows[0]!.n,
        });
      const { rows } = await db.query(
        `UPDATE encounters SET status = 'finished', ended_at = now(), version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        [id],
      );
      if (e.appointment_id) {
        await db.query(
          `UPDATE appointments SET status = 'completed', version = version + 1, updated_at = now() WHERE id = $1 AND status = 'in_progress'`,
          [e.appointment_id],
        );
        await db.query(
          `INSERT INTO appointment_events (appointment_id, from_status, to_status, actor_id) VALUES ($1, 'in_progress', 'completed', $2)`,
          [e.appointment_id, actor.actorId],
        );
      }
      await recordAudit(db, actor, { action: 'encounter.finished', entityType: 'encounter', entityId: id, patientId: e.patient_id });
      return view(rows[0]);
    });
  },

  async addDiagnosis(actor: Actor, id: string, d: { code: string; description: string; kind: string }) {
    return withTransaction(async (db: pg.PoolClient) => {
      const e = await encounterFor(actor, id, 'encounter.diagnosis', db, true);
      requireActive(e);
      const { rows } = await db.query(
        `INSERT INTO diagnoses (encounter_id, patient_id, code, description, kind, recorded_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [id, e.patient_id, d.code, d.description, d.kind, actor.actorId],
      );
      await recordAudit(db, actor, {
        action: 'diagnosis.recorded',
        entityType: 'diagnosis',
        entityId: rows[0].id,
        patientId: e.patient_id,
        after: { code: d.code, kind: d.kind },
      });
      return rows[0];
    });
  },
};
