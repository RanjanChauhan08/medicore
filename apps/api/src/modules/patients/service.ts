import { DateTime } from 'luxon';
import { env } from '../../config/env.js';
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess, visiblePatientsClause, type Basis } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { CONSENT_TYPES, type ConsentType } from '../../lib/consent.js';
import type { Actor } from '../../lib/context.js';
import { AppError, conflict, forbidden, notFound } from '../../lib/errors.js';
import { queueNotification } from '../../lib/notify.js';
import { decodeCursor, paginate } from '../../lib/pagination.js';
import { assertVersion } from '../../lib/state.js';

export interface PatientRow {
  id: string;
  mrn: string;
  user_id: string | null;
  given_name: string;
  family_name: string;
  date_of_birth: string;
  sex: string;
  phone: string | null;
  email: string | null;
  address_line: string | null;
  city: string | null;
  postal_code: string | null;
  preferred_language: string;
  timezone: string;
  version: number;
  created_at: Date;
}

/** Shapes a patient for the caller: the lab sees identification only; contact details need another basis. */
export function toPatient(r: PatientRow, basis: Basis) {
  const base = {
    id: r.id,
    mrn: r.mrn,
    givenName: r.given_name,
    familyName: r.family_name,
    dateOfBirth: r.date_of_birth,
    sex: r.sex,
  };
  if (basis === 'lab') return base;
  return {
    ...base,
    phone: r.phone,
    email: r.email,
    addressLine: r.address_line,
    city: r.city,
    postalCode: r.postal_code,
    preferredLanguage: r.preferred_language,
    timezone: r.timezone,
    hasPortalAccount: Boolean(r.user_id),
    version: r.version,
    createdAt: r.created_at,
  };
}

export interface RegisterInput {
  givenName: string;
  familyName: string;
  dateOfBirth: string;
  sex: string;
  phone?: string;
  email?: string;
  addressLine?: string;
  city?: string;
  postalCode?: string;
  preferredLanguage?: string;
  timezone?: string;
  consents?: Partial<Record<ConsentType, boolean>>;
  confirmNotDuplicate?: boolean;
}

async function loadPatient(db: Db, id: string, lock = false) {
  const { rows } = await db.query<PatientRow>(`SELECT * FROM patients WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  return rows[0] ?? null;
}

export const patientService = {
  async register(actor: Actor, input: RegisterInput) {
    if (DateTime.fromISO(input.dateOfBirth) > DateTime.now())
      throw new AppError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', {
        fields: { dateOfBirth: ['Date of birth cannot be in the future.'] },
      });
    return withTransaction(async (db) => {
      if (!input.confirmNotDuplicate) {
        const { rows } = await db.query<{ mrn: string }>(
          `SELECT mrn FROM patients WHERE lower(given_name) = lower($1) AND lower(family_name) = lower($2) AND date_of_birth = $3 LIMIT 1`,
          [input.givenName, input.familyName, input.dateOfBirth],
        );
        if (rows[0])
          throw conflict(
            'POSSIBLE_DUPLICATE',
            'A patient with the same name and date of birth already exists. Check before registering again.',
            {
              existingMrn: rows[0].mrn,
            },
          );
      }
      const { rows } = await db.query<PatientRow>(
        `INSERT INTO patients (given_name, family_name, date_of_birth, sex, phone, email, address_line, city, postal_code, preferred_language, timezone, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
        [
          input.givenName,
          input.familyName,
          input.dateOfBirth,
          input.sex,
          input.phone ?? null,
          input.email ?? null,
          input.addressLine ?? null,
          input.city ?? null,
          input.postalCode ?? null,
          input.preferredLanguage ?? 'en',
          input.timezone ?? 'Asia/Kolkata',
          actor.actorId,
        ],
      );
      const patient = rows[0]!;
      for (const type of CONSENT_TYPES) {
        const given = input.consents?.[type];
        if (given === undefined) continue;
        await setConsent(db, actor, patient.id, type, given ? 'granted' : 'revoked', 'in_person', 'Recorded at registration');
      }
      await recordAudit(db, actor, {
        action: 'patient.registered',
        entityType: 'patient',
        entityId: patient.id,
        patientId: patient.id,
        after: { mrn: patient.mrn },
      });
      return toPatient(patient, 'administrative');
    });
  },

  async search(actor: Actor, q: { q?: string; limit: number; cursor?: string }) {
    const cursor = decodeCursor(q.cursor);
    const params: unknown[] = [actor.actorId];
    const where = [visiblePatientsClause(actor, 'p.id', '$1')];
    if (q.q) {
      params.push(q.q.trim());
      const i = params.length;
      where.push(
        `(p.mrn = upper($${i}) OR lower(p.family_name) LIKE lower($${i}) || '%' OR lower(p.given_name) LIKE lower($${i}) || '%'
          OR lower(p.given_name || ' ' || p.family_name) LIKE lower($${i}) || '%' OR p.phone = $${i})`,
      );
    }
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where.push(`(p.created_at, p.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(q.limit + 1);
    const { rows } = await pool.query<PatientRow & { cursor_ts: string }>(
      `SELECT p.*, p.created_at::text AS cursor_ts FROM patients p WHERE ${where.join(' AND ')}
        ORDER BY p.created_at DESC, p.id DESC LIMIT $${params.length}`,
      params,
    );
    const page = paginate(rows, q.limit);
    const basis: Basis =
      actor.role === 'lab_technician'
        ? 'lab'
        : actor.role === 'patient'
          ? 'self'
          : actor.role === 'billing_officer'
            ? 'billing'
            : 'administrative';
    return { items: page.items.map((r) => toPatient(r, basis)), nextCursor: page.nextCursor };
  },

  async get(actor: Actor, id: string) {
    const basis = await requirePatientAccess(actor, id, 'demographics', 'patient.demographics');
    const row = await loadPatient(pool, id);
    if (!row) throw notFound('Patient');
    return { ...toPatient(row, basis), accessBasis: basis };
  },

  async update(actor: Actor, id: string, changes: Partial<RegisterInput>, ifMatch: string | undefined) {
    const basis = await requirePatientAccess(actor, id, 'demographics', 'patient.demographics.update');
    if (!['self', 'administrative'].includes(basis)) throw forbidden();
    return withTransaction(async (db) => {
      const row = await loadPatient(db, id, true);
      if (!row) throw notFound('Patient');
      assertVersion(ifMatch, row.version);
      // Patients may change their contact details only; identity fields go through reception.
      const allowed =
        basis === 'self'
          ? (['phone', 'email', 'addressLine', 'city', 'postalCode', 'preferredLanguage', 'timezone'] as const)
          : ([
              'givenName',
              'familyName',
              'dateOfBirth',
              'sex',
              'phone',
              'email',
              'addressLine',
              'city',
              'postalCode',
              'preferredLanguage',
              'timezone',
            ] as const);
      const column: Record<string, string> = {
        givenName: 'given_name',
        familyName: 'family_name',
        dateOfBirth: 'date_of_birth',
        sex: 'sex',
        phone: 'phone',
        email: 'email',
        addressLine: 'address_line',
        city: 'city',
        postalCode: 'postal_code',
        preferredLanguage: 'preferred_language',
        timezone: 'timezone',
      };
      const rejected = Object.keys(changes).filter((k) => !(allowed as readonly string[]).includes(k));
      if (rejected.length) throw forbidden(`You cannot change: ${rejected.join(', ')}.`);
      const sets: string[] = [];
      const params: unknown[] = [id];
      const before: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(changes)) {
        params.push(v === '' ? null : v);
        sets.push(`${column[k]} = $${params.length}`);
        before[k] = (row as unknown as Record<string, unknown>)[column[k]!];
      }
      if (!sets.length) return toPatient(row, basis);
      const { rows } = await db.query<PatientRow>(
        `UPDATE patients SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1 RETURNING *`,
        params,
      );
      await recordAudit(db, actor, {
        action: 'patient.updated',
        entityType: 'patient',
        entityId: id,
        patientId: id,
        before,
        after: changes,
      });
      return toPatient(rows[0]!, basis);
    });
  },

  async summary(actor: Actor, id: string) {
    const basis = await requirePatientAccess(actor, id, 'clinical', 'patient.summary');
    const patientView = basis === 'self';
    const [patient, allergies, diagnoses, meds, labs, appts, consents, team] = await Promise.all([
      loadPatient(pool, id),
      pool.query('SELECT id, substance, reaction, severity, created_at FROM allergies WHERE patient_id = $1 ORDER BY created_at', [id]),
      pool.query(
        `SELECT id, encounter_id, code, description, kind, created_at FROM diagnoses WHERE patient_id = $1 ${patientView ? "AND kind = 'confirmed'" : ''}
          ORDER BY created_at DESC LIMIT 20`,
        [id],
      ),
      pool.query(
        `SELECT mo.id, mo.medication_code, m.name AS medication_name, mo.dose, mo.unit, mo.route, mo.frequency_per_day, mo.duration_days, mo.status, mo.signed_at
           FROM medication_orders mo JOIN medications m ON m.code = mo.medication_code
          WHERE mo.patient_id = $1 AND mo.status IN ('active'${patientView ? '' : ", 'draft'"}) ORDER BY mo.created_at DESC`,
        [id],
      ),
      pool.query(
        `SELECT lo.id, lo.test_code, t.name AS test_name, lo.status, lr.value, lr.unit, lr.flag, lr.ref_low, lr.ref_high, lo.resulted_at
           FROM lab_orders lo JOIN lab_tests t ON t.code = lo.test_code LEFT JOIN lab_results lr ON lr.lab_order_id = lo.id AND lr.is_current
          WHERE lo.patient_id = $1 ${patientView ? "AND lo.status = 'verified'" : ''} ORDER BY lo.created_at DESC LIMIT 20`,
        [id],
      ),
      pool.query(
        `SELECT a.id, a.starts_at, a.ends_at, a.status, a.type, a.timezone, u.full_name AS provider_name, d.name AS department_name
           FROM appointments a JOIN users u ON u.id = a.provider_id JOIN departments d ON d.id = a.department_id
          WHERE a.patient_id = $1 AND a.starts_at > now() - interval '1 day' AND a.status IN ('booked', 'checked_in', 'in_progress') ORDER BY a.starts_at LIMIT 10`,
        [id],
      ),
      pool.query('SELECT type, status, method, updated_at FROM consents WHERE patient_id = $1 ORDER BY type', [id]),
      pool.query(
        `SELECT ct.id, ct.user_id, u.full_name AS name, u.role, ct.relationship, ct.starts_at, ct.ends_at FROM care_team_members ct JOIN users u ON u.id = ct.user_id
          WHERE ct.patient_id = $1 AND (ct.ends_at IS NULL OR ct.ends_at > now()) ORDER BY ct.starts_at`,
        [id],
      ),
    ]);
    if (!patient) throw notFound('Patient');
    return {
      patient: toPatient(patient, basis),
      accessBasis: basis,
      allergies: allergies.rows,
      diagnoses: diagnoses.rows,
      medications: meds.rows,
      labResults: labs.rows,
      upcomingAppointments: appts.rows,
      consents: consents.rows,
      careTeam: team.rows,
    };
  },

  async addAllergy(actor: Actor, patientId: string, a: { substance: string; reaction?: string; severity: string }) {
    await requirePatientAccess(actor, patientId, 'clinical', 'patient.allergies.write');
    return withTransaction(async (db) => {
      const { rows } = await db.query(
        `INSERT INTO allergies (patient_id, substance, reaction, severity, recorded_by) VALUES ($1, $2, $3, $4, $5)
         RETURNING id, substance, reaction, severity, created_at`,
        [patientId, a.substance, a.reaction ?? null, a.severity, actor.actorId],
      );
      await recordAudit(db, actor, { action: 'allergy.recorded', entityType: 'allergy', entityId: rows[0].id, patientId, after: a });
      return rows[0];
    });
  },

  async addCareTeamMember(actor: Actor, patientId: string, m: { userId: string; relationship: 'nurse' | 'consulting' }) {
    const basis = await requirePatientAccess(actor, patientId, 'clinical', 'patient.care_team.assign');
    if (basis !== 'care_team') throw forbidden('Only a member of the care team (not break-glass access) can assign others.');
    return withTransaction(async (db) => {
      const { rows: u } = await db.query<{ role: string }>('SELECT role FROM users WHERE id = $1 AND disabled_at IS NULL', [m.userId]);
      const expected = m.relationship === 'nurse' ? 'nurse' : 'doctor';
      if (u[0]?.role !== expected) throw new AppError(422, 'INVALID_CARE_TEAM_MEMBER', `The selected user is not an active ${expected}.`);
      const { rows } = await db.query(
        `INSERT INTO care_team_members (patient_id, user_id, relationship, created_by) VALUES ($1, $2, $3, $4)
         ON CONFLICT (patient_id, user_id, relationship) WHERE ends_at IS NULL DO UPDATE SET created_by = EXCLUDED.created_by
         RETURNING id, user_id, relationship, starts_at`,
        [patientId, m.userId, m.relationship, actor.actorId],
      );
      await recordAudit(db, actor, {
        action: 'care_team.assigned',
        entityType: 'care_team_member',
        entityId: rows[0].id,
        patientId,
        after: m,
      });
      return rows[0];
    });
  },

  async endCareTeamMember(actor: Actor, patientId: string, memberId: string) {
    const basis = await requirePatientAccess(actor, patientId, 'clinical', 'patient.care_team.remove');
    if (basis !== 'care_team') throw forbidden();
    return withTransaction(async (db) => {
      const { rows } = await db.query(
        `UPDATE care_team_members SET ends_at = now() WHERE id = $1 AND patient_id = $2 AND (ends_at IS NULL OR ends_at > now()) RETURNING id, user_id, relationship`,
        [memberId, patientId],
      );
      if (!rows[0]) throw notFound('Care team member');
      await recordAudit(db, actor, {
        action: 'care_team.ended',
        entityType: 'care_team_member',
        entityId: memberId,
        patientId,
        after: rows[0],
      });
      return rows[0];
    });
  },

  /**
   * Emergency ("break-glass") access: a clinician outside the care team states a reason and gets
   * time-limited access. It is always allowed, always audited, and administrators are notified.
   */
  async breakGlass(actor: Actor, patientId: string, reason: string) {
    return withTransaction(async (db) => {
      const exists = await db.query('SELECT 1 FROM patients WHERE id = $1', [patientId]);
      if (!exists.rowCount) throw notFound('Patient');
      // Every use is its own grant row (break-glass rows always carry an expiry), so each is audited separately.
      const { rows } = await db.query<{ id: string; ends_at: Date }>(
        `INSERT INTO care_team_members (patient_id, user_id, relationship, reason, ends_at, created_by)
         VALUES ($1, $2, 'break_glass', $3, now() + make_interval(hours => $4), $2) RETURNING id, ends_at`,
        [patientId, actor.actorId, reason, env.BREAK_GLASS_HOURS],
      );
      const g = rows[0]!;
      await recordAudit(db, actor, {
        action: 'record.break_glass',
        entityType: 'care_team_member',
        entityId: g.id,
        patientId,
        after: { reason, until: g.ends_at },
      });
      const admins = await db.query<{ id: string }>(`SELECT id FROM users WHERE role = 'hospital_admin' AND disabled_at IS NULL`);
      for (const a of admins.rows)
        await queueNotification(db, {
          userId: a.id,
          channel: 'email',
          template: 'security.break_glass',
          subject: 'Break-glass access used',
          body: `A ${actor.role} used emergency access to a patient record. Review it in the audit trail (request ${actor.requestId ?? 'n/a'}).`,
          dedupeKey: `break-glass:${g.id}:${a.id}`,
        });
      return { grantId: g.id, expiresAt: g.ends_at };
    });
  },

  async accessLog(actor: Actor, patientId: string, q: { limit: number; cursor?: string }) {
    if (actor.role === 'patient') await requirePatientAccess(actor, patientId, 'demographics', 'patient.access_log');
    else if (actor.role !== 'hospital_admin') throw forbidden();
    const cursor = decodeCursor(q.cursor);
    const params: unknown[] = [patientId, q.limit + 1];
    let where = 'l.patient_id = $1';
    if (cursor) {
      params.push(cursor.createdAt, Number(cursor.id));
      where += ` AND (l.created_at, l.id) < ($3::timestamptz, $4)`;
    }
    const { rows } = await pool.query(
      `SELECT l.id, l.created_at, l.created_at::text AS cursor_ts, l.resource, l.basis, l.outcome, l.actor_role, u.full_name AS actor_name
         FROM record_access_log l LEFT JOIN users u ON u.id = l.actor_id WHERE ${where} ORDER BY l.created_at DESC, l.id DESC LIMIT $2`,
      params,
    );
    return paginate(rows, q.limit);
  },

  async consents(actor: Actor, patientId: string) {
    await requirePatientAccess(actor, patientId, 'demographics', 'patient.consents');
    const [current, history] = await Promise.all([
      pool.query('SELECT type, status, method, version, updated_at FROM consents WHERE patient_id = $1 ORDER BY type', [patientId]),
      pool.query(
        `SELECT e.type, e.status, e.method, e.note, e.created_at, u.full_name AS changed_by_name, u.role AS changed_by_role
           FROM consent_events e LEFT JOIN users u ON u.id = e.changed_by WHERE e.patient_id = $1 ORDER BY e.created_at DESC, e.id DESC LIMIT 50`,
        [patientId],
      ),
    ]);
    const byType = new Map(current.rows.map((r) => [r.type, r]));
    return {
      current: CONSENT_TYPES.map((t) => byType.get(t) ?? { type: t, status: 'not_recorded', method: null, version: 0, updated_at: null }),
      history: history.rows,
    };
  },

  async changeConsent(
    actor: Actor,
    patientId: string,
    type: ConsentType,
    c: { status: 'granted' | 'revoked'; method?: string; note?: string },
  ) {
    const basis = await requirePatientAccess(actor, patientId, 'demographics', 'patient.consents.change');
    if (!['self', 'administrative'].includes(basis)) throw forbidden();
    const method = basis === 'self' ? 'portal' : (c.method ?? 'in_person');
    if (basis !== 'self' && method === 'portal')
      throw new AppError(400, 'VALIDATION_ERROR', 'Staff must record consent as in person or on paper.');
    return withTransaction(async (db) => setConsent(db, actor, patientId, type, c.status, method, c.note));
  },
};

async function setConsent(db: Db, actor: Actor, patientId: string, type: ConsentType, status: string, method: string, note?: string) {
  const { rows: before } = await db.query<{ status: string }>(
    'SELECT status FROM consents WHERE patient_id = $1 AND type = $2 FOR UPDATE',
    [patientId, type],
  );
  const { rows } = await db.query<{ id: string; version: number; updated_at: Date }>(
    `INSERT INTO consents (patient_id, type, status, method, recorded_by) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (patient_id, type) DO UPDATE SET status = EXCLUDED.status, method = EXCLUDED.method, recorded_by = EXCLUDED.recorded_by,
       version = consents.version + 1, updated_at = now()
     RETURNING id, version, updated_at`,
    [patientId, type, status, method, actor.actorId],
  );
  const consent = rows[0]!;
  await db.query(
    `INSERT INTO consent_events (consent_id, patient_id, type, status, method, changed_by, note) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [consent.id, patientId, type, status, method, actor.actorId, note ?? null],
  );
  await recordAudit(db, actor, {
    action: `consent.${status}`,
    entityType: 'consent',
    entityId: consent.id,
    patientId,
    before: before[0] ? { status: before[0].status } : null,
    after: { type, status, method },
  });
  // Revoking data sharing stops any export that has not started yet.
  if (type === 'data_sharing' && status === 'revoked')
    await db.query(
      `UPDATE fhir_exchanges SET status = 'blocked', error = 'Consent to data sharing was revoked', finished_at = now()
        WHERE patient_id = $1 AND direction = 'export' AND status = 'queued'`,
      [patientId],
    );
  return { type, status, method, version: consent.version, updatedAt: consent.updated_at };
}
