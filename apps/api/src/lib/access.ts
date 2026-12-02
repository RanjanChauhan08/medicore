/**
 * Record-level authorization. The role check (lib/permissions.ts) says what a role may ever do; this
 * module says whether THIS user may see THIS patient's record, and logs every decision.
 *
 *   patient          -> only their own record                                   (basis: self)
 *   doctor / nurse   -> patients whose care team they are on, or break-glass    (care_team / break_glass)
 *   receptionist     -> demographics of any patient, never clinical content      (administrative)
 *   billing officer  -> demographics and invoices, never clinical content        (billing)
 *   lab technician   -> patients with an open (or recent) lab order              (lab)
 *   hospital admin   -> no patient records at all (manages the system, not care)
 *
 * A user without any basis gets 404 (not 403), so record ids cannot be probed (IDOR protection).
 */
import { pool, type Db } from '../db/pool.js';
import type { Actor } from './context.js';
import { forbidden, notFound } from './errors.js';
import { recordAccess } from './metrics.js';

export type Basis = 'self' | 'care_team' | 'break_glass' | 'administrative' | 'lab' | 'billing';
export type Scope = 'demographics' | 'clinical' | 'lab' | 'billing';

const ALLOWED: Record<Scope, Basis[]> = {
  demographics: ['self', 'care_team', 'break_glass', 'administrative', 'lab', 'billing'],
  clinical: ['self', 'care_team', 'break_glass'],
  lab: ['self', 'care_team', 'break_glass', 'lab'],
  billing: ['self', 'billing'],
};

/** SQL fragment: an active care-team membership of user $u for patient alias p. */
export const ACTIVE_CARE_TEAM = (patientCol: string, userParam: string) =>
  `EXISTS (SELECT 1 FROM care_team_members ct WHERE ct.patient_id = ${patientCol} AND ct.user_id = ${userParam}
             AND ct.starts_at <= now() AND (ct.ends_at IS NULL OR ct.ends_at > now()))`;

/** SQL fragment: a lab order that makes the patient visible to the lab. */
export const LAB_RELATIONSHIP = (patientCol: string) =>
  `EXISTS (SELECT 1 FROM lab_orders lo WHERE lo.patient_id = ${patientCol}
             AND (lo.status NOT IN ('verified', 'cancelled') OR lo.updated_at > now() - interval '7 days'))`;

export async function resolveBasis(db: Db, actor: Pick<Actor, 'actorId' | 'role'>, patientId: string): Promise<Basis | null> {
  switch (actor.role) {
    case 'patient': {
      const { rowCount } = await db.query('SELECT 1 FROM patients WHERE id = $1 AND user_id = $2', [patientId, actor.actorId]);
      return rowCount ? 'self' : null;
    }
    case 'doctor':
    case 'nurse': {
      const { rows } = await db.query<{ relationship: string }>(
        `SELECT relationship FROM care_team_members WHERE patient_id = $1 AND user_id = $2
            AND starts_at <= now() AND (ends_at IS NULL OR ends_at > now())
          ORDER BY (relationship = 'break_glass') LIMIT 1`,
        [patientId, actor.actorId],
      );
      if (!rows[0]) return null;
      return rows[0].relationship === 'break_glass' ? 'break_glass' : 'care_team';
    }
    case 'receptionist':
    case 'billing_officer': {
      const { rowCount } = await db.query('SELECT 1 FROM patients WHERE id = $1', [patientId]);
      return rowCount ? (actor.role === 'receptionist' ? 'administrative' : 'billing') : null;
    }
    case 'lab_technician': {
      const { rowCount } = await db.query(`SELECT 1 FROM patients p WHERE p.id = $1 AND ${LAB_RELATIONSHIP('p.id')}`, [patientId]);
      return rowCount ? 'lab' : null;
    }
    default:
      return null;
  }
}

/** Writes one row to the append-only access log (skipped if the patient id does not exist at all). */
export async function logAccess(actor: Actor, patientId: string, resource: string, basis: Basis | 'none', outcome: 'allowed' | 'denied') {
  recordAccess.inc({ outcome, basis });
  await pool.query(
    `INSERT INTO record_access_log (patient_id, actor_id, actor_role, resource, basis, outcome, request_id, ip)
     SELECT $1, $2, $3, $4, $5, $6, $7, $8 WHERE EXISTS (SELECT 1 FROM patients WHERE id = $1)`,
    [patientId, actor.actorId, actor.role, resource, basis, outcome, actor.requestId ?? null, actor.ip ?? null],
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Throws 404 if the user has no relationship with the patient, 403 if they have one but not for this
 * kind of data (e.g. a receptionist asking for diagnoses). Logs the outcome either way.
 */
export async function requirePatientAccess(actor: Actor, patientId: string, scope: Scope, resource: string, db: Db = pool): Promise<Basis> {
  if (!UUID.test(patientId)) throw notFound('Patient');
  const basis = await resolveBasis(db, actor, patientId);
  if (!basis) {
    await logAccess(actor, patientId, resource, 'none', 'denied');
    throw notFound('Patient');
  }
  if (!ALLOWED[scope].includes(basis)) {
    await logAccess(actor, patientId, resource, basis, 'denied');
    throw forbidden('Your role cannot view this part of the patient record.');
  }
  await logAccess(actor, patientId, resource, basis, 'allowed');
  return basis;
}

/** WHERE-clause for lists: only rows whose patient the actor may see. `param` is the actor id placeholder. */
export function visiblePatientsClause(actor: Pick<Actor, 'role'>, patientCol: string, param: string): string {
  switch (actor.role) {
    case 'patient':
      return `${patientCol} IN (SELECT id FROM patients WHERE user_id = ${param})`;
    case 'doctor':
    case 'nurse':
      return ACTIVE_CARE_TEAM(patientCol, param);
    case 'receptionist':
    case 'billing_officer':
      return `(${param}::uuid IS NOT NULL)`;
    case 'lab_technician':
      return `(${param}::uuid IS NOT NULL AND ${LAB_RELATIONSHIP(patientCol)})`;
    default:
      return 'false';
  }
}
