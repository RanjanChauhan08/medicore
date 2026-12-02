/**
 * Appointment workflow engine: booking against provider availability (in the provider's time zone),
 * conflict prevention, cancellation rules, check-in / no-show, rescheduling and the waiting list.
 *
 * Double booking is prevented in two layers: the service checks availability for a helpful error, and
 * PostgreSQL exclusion constraints make overlapping live appointments impossible even when requests race.
 */
import type pg from 'pg';
import { DateTime } from 'luxon';
import { env } from '../../config/env.js';
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import type { Actor } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { appointmentOutcomes } from '../../lib/metrics.js';
import { queueNotification } from '../../lib/notify.js';
import { emit } from '../../lib/outbox.js';
import { decodeCursor, paginate } from '../../lib/pagination.js';
import { fitsSchedule, formatLocal, type ScheduleRule } from '../../lib/schedule.js';
import { APPOINTMENT, assertTransition } from '../../lib/state.js';

export const LIVE_STATUSES = ['booked', 'checked_in', 'in_progress'] as const;

export interface BookInput {
  patientId: string;
  providerId: string;
  startsAt: string;
  endsAt?: string;
  type?: 'consultation' | 'follow_up' | 'procedure' | 'telehealth';
  reason?: string;
}

interface AppointmentRow {
  id: string;
  patient_id: string;
  provider_id: string;
  department_id: string;
  starts_at: Date;
  ends_at: Date;
  timezone: string;
  type: string;
  reason: string | null;
  status: (typeof APPOINTMENT_STATUSES)[number];
  version: number;
  created_at: Date;
}
export const APPOINTMENT_STATUSES = ['booked', 'checked_in', 'in_progress', 'completed', 'cancelled', 'no_show'] as const;

const SELECT = `SELECT a.*, a.created_at::text AS cursor_ts, p.mrn, p.given_name || ' ' || p.family_name AS patient_name,
    u.full_name AS provider_name, d.name AS department_name
  FROM appointments a JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = a.provider_id JOIN departments d ON d.id = a.department_id`;

export function toAppointment(r: Record<string, unknown>) {
  return {
    id: r.id,
    patientId: r.patient_id,
    patientName: r.patient_name,
    mrn: r.mrn,
    providerId: r.provider_id,
    providerName: r.provider_name,
    departmentId: r.department_id,
    departmentName: r.department_name,
    startsAt: r.starts_at,
    endsAt: r.ends_at,
    timezone: r.timezone,
    localTime: formatLocal(r.starts_at as Date, r.timezone as string),
    type: r.type,
    reason: r.reason,
    status: r.status,
    cancelReason: r.cancel_reason ?? null,
    checkedInAt: r.checked_in_at ?? null,
    version: r.version,
    createdAt: r.created_at,
  };
}

/** Which appointments a role may see (record-level). $1 is always the actor id. */
function visibility(actor: Actor): string {
  switch (actor.role) {
    case 'patient':
      return 'a.patient_id IN (SELECT id FROM patients WHERE user_id = $1)';
    case 'doctor':
      return 'a.provider_id = $1';
    case 'nurse':
      return `(a.department_id = (SELECT department_id FROM staff_profiles WHERE user_id = $1)
               OR EXISTS (SELECT 1 FROM care_team_members ct WHERE ct.patient_id = a.patient_id AND ct.user_id = $1 AND (ct.ends_at IS NULL OR ct.ends_at > now())))`;
    case 'receptionist':
      return '$1::uuid IS NOT NULL';
    default:
      return 'false';
  }
}

async function loadVisible(db: Db, actor: Actor, id: string, lock = false): Promise<AppointmentRow & Record<string, unknown>> {
  const { rows } = await db.query(`${SELECT} WHERE a.id = $2 AND ${visibility(actor)} ${lock ? 'FOR UPDATE OF a' : ''}`, [
    actor.actorId,
    id,
  ]);
  if (!rows[0]) throw notFound('Appointment');
  return rows[0];
}

async function patientFor(db: Db, actor: Actor, patientId: string) {
  const { rows } = await db.query<{ id: string; user_id: string | null; given_name: string; timezone: string }>(
    'SELECT id, user_id, given_name, timezone FROM patients WHERE id = $1',
    [patientId],
  );
  const p = rows[0];
  // Patients book only for themselves; a wrong id looks exactly like a missing one.
  if (!p || (actor.role === 'patient' && p.user_id !== actor.actorId)) throw notFound('Patient');
  return p;
}

async function logEvent(db: Db, appointmentId: string, from: string | null, to: string, actorId: string | null, reason?: string | null) {
  await db.query('INSERT INTO appointment_events (appointment_id, from_status, to_status, actor_id, reason) VALUES ($1, $2, $3, $4, $5)', [
    appointmentId,
    from,
    to,
    actorId,
    reason ?? null,
  ]);
}

/** Validates and inserts one appointment inside the caller's transaction. */
async function insertAppointment(db: pg.PoolClient, actor: Actor, input: BookInput, rescheduledFrom?: string) {
  const patient = await patientFor(db, actor, input.patientId);
  const { rows: prov } = await db.query<{ department_id: string | null }>(
    `SELECT sp.department_id FROM users u JOIN staff_profiles sp ON sp.user_id = u.id WHERE u.id = $1 AND u.role = 'doctor' AND u.disabled_at IS NULL`,
    [input.providerId],
  );
  if (!prov[0]) throw new AppError(422, 'PROVIDER_UNAVAILABLE', 'The selected doctor is not available for booking.');

  const start = new Date(input.startsAt);
  const now = Date.now();
  if (start.getTime() < now + 5 * 60_000)
    throw new AppError(422, 'APPOINTMENT_IN_PAST', 'Appointments must start at least 5 minutes from now.');
  if (start.getTime() > now + env.BOOKING_HORIZON_DAYS * 86_400_000)
    throw new AppError(422, 'BEYOND_BOOKING_HORIZON', `Appointments can be booked up to ${env.BOOKING_HORIZON_DAYS} days ahead.`);

  const { rows: rules } = await db.query<ScheduleRule & { department_id: string }>(
    'SELECT department_id, weekday, start_time::text, end_time::text, slot_minutes, timezone FROM provider_schedules WHERE provider_id = $1',
    [input.providerId],
  );
  if (!rules.length) throw new AppError(422, 'PROVIDER_UNAVAILABLE', 'The selected doctor has no working hours set.');
  // Default length: one slot of the block the start falls in.
  let end = input.endsAt ? new Date(input.endsAt) : null;
  if (!end) {
    const probe = rules.map((r) => fitsSchedule(start, new Date(start.getTime() + r.slot_minutes * 60_000), [r])).find((f) => f.ok);
    end = new Date(start.getTime() + (probe && probe.ok ? probe.slotMinutes : rules[0]!.slot_minutes) * 60_000);
  }
  if (end <= start)
    throw new AppError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', {
      fields: { endsAt: ['End must be after start.'] },
    });
  const fit = fitsSchedule(start, end, rules);
  if (!fit.ok) {
    const zone = rules[0]!.timezone;
    throw new AppError(
      422,
      fit.reason,
      fit.reason === 'OUTSIDE_WORKING_HOURS'
        ? `The doctor does not work at ${formatLocal(start, zone)}. Pick a time from the available slots.`
        : 'Appointments must start on a slot boundary and last whole slots. Pick a time from the available slots.',
      { timezone: zone },
    );
  }
  const blocked = await db.query('SELECT 1 FROM schedule_blocks WHERE provider_id = $1 AND starts_at < $3 AND ends_at > $2', [
    input.providerId,
    start,
    end,
  ]);
  if (blocked.rowCount) throw new AppError(409, 'PROVIDER_BLOCKED', 'The doctor is not available at this time (leave or blocked time).');

  const rule = rules.find((r) => fitsSchedule(start, end!, [r]).ok)!;
  const { rows } = await db.query<AppointmentRow>(
    `INSERT INTO appointments (patient_id, provider_id, department_id, starts_at, ends_at, timezone, type, reason, booked_by, rescheduled_from)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [
      patient.id,
      input.providerId,
      rule.department_id,
      start,
      end,
      rule.timezone,
      input.type ?? 'consultation',
      input.reason ?? null,
      actor.actorId,
      rescheduledFrom ?? null,
    ],
  );
  const appt = rows[0]!;
  // The booked doctor joins the patient's care team, which is what lets them open the record.
  await db.query(
    `INSERT INTO care_team_members (patient_id, user_id, relationship, created_by) VALUES ($1, $2, 'attending', $3)
     ON CONFLICT (patient_id, user_id, relationship) WHERE ends_at IS NULL DO NOTHING`,
    [patient.id, input.providerId, actor.actorId],
  );
  await logEvent(db, appt.id, null, 'booked', actor.actorId, rescheduledFrom ? 'rescheduled' : null);
  await recordAudit(db, actor, {
    action: 'appointment.booked',
    entityType: 'appointment',
    entityId: appt.id,
    patientId: patient.id,
    after: { providerId: input.providerId, startsAt: start, endsAt: end, rescheduledFrom },
  });
  await emit(db, 'appointment.booked', { appointmentId: appt.id });
  return appt;
}

async function withConflictMetrics<T>(fn: () => Promise<T>): Promise<T> {
  try {
    const out = await fn();
    appointmentOutcomes.inc({ outcome: 'booked' });
    return out;
  } catch (err) {
    const code = (err as { code?: string }).code;
    appointmentOutcomes.inc({ outcome: code === '23P01' || (err as AppError).status === 409 ? 'conflict' : 'rejected' });
    throw err;
  }
}

export const appointmentService = {
  async book(actor: Actor, input: BookInput) {
    const appt = await withConflictMetrics(() => withTransaction((db) => insertAppointment(db, actor, input)));
    return this.get(actor, appt.id);
  },

  async get(actor: Actor, id: string) {
    return toAppointment(await loadVisible(pool, actor, id));
  },

  async list(
    actor: Actor,
    q: {
      from?: string;
      to?: string;
      status?: string;
      providerId?: string;
      patientId?: string;
      limit: number;
      cursor?: string;
      order: 'asc' | 'desc';
    },
  ) {
    const params: unknown[] = [actor.actorId];
    const where = [visibility(actor)];
    const add = (sql: string, v: unknown) => {
      params.push(v);
      where.push(sql.replace('?', `$${params.length}`));
    };
    if (q.from) add('a.starts_at >= ?', q.from);
    if (q.to) add('a.starts_at < ?', q.to);
    if (q.status) add('a.status = ANY(?)', q.status.split(','));
    if (q.providerId) add('a.provider_id = ?', q.providerId);
    if (q.patientId) add('a.patient_id = ?', q.patientId);
    const cursor = decodeCursor(q.cursor);
    const cmp = q.order === 'asc' ? '>' : '<';
    if (cursor) {
      params.push(cursor.createdAt, cursor.id);
      where.push(`(a.starts_at, a.id) ${cmp} ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(q.limit + 1);
    const { rows } = await pool.query(
      `${SELECT.replace('a.created_at::text AS cursor_ts', 'a.starts_at::text AS cursor_ts')} WHERE ${where.join(' AND ')}
        ORDER BY a.starts_at ${q.order}, a.id ${q.order} LIMIT $${params.length}`,
      params,
    );
    const page = paginate(rows as never[], q.limit);
    return { items: page.items.map(toAppointment), nextCursor: page.nextCursor };
  },

  async cancel(actor: Actor, id: string, reason: string) {
    return withTransaction(async (db) => {
      const a = await loadVisible(db, actor, id, true);
      if (actor.role === 'doctor' && a.provider_id !== actor.actorId) throw forbidden();
      assertTransition(APPOINTMENT, 'appointment', a.status, 'cancelled');
      if (actor.role === 'patient' && new Date(a.starts_at).getTime() - Date.now() < env.PATIENT_CANCEL_CUTOFF_HOURS * 3_600_000)
        throw new AppError(
          422,
          'CANCELLATION_WINDOW_PASSED',
          `Appointments can be cancelled online up to ${env.PATIENT_CANCEL_CUTOFF_HOURS} hours before. Please call reception.`,
        );
      await this.markCancelled(db, actor, a, reason);
      return toAppointment(await loadVisible(db, actor, id));
    });
  },

  async markCancelled(db: pg.PoolClient, actor: Actor, a: AppointmentRow, reason: string) {
    const res = await db.query(
      `UPDATE appointments SET status = 'cancelled', cancelled_at = now(), cancelled_by = $2, cancel_reason = $3, version = version + 1, updated_at = now()
        WHERE id = $1 AND status = $4`,
      [a.id, actor.actorId, reason, a.status],
    );
    if (!res.rowCount) throw new AppError(409, 'CONCURRENT_UPDATE', 'The appointment was changed at the same time. Reload and try again.');
    await logEvent(db, a.id, a.status, 'cancelled', actor.actorId, reason);
    await recordAudit(db, actor, {
      action: 'appointment.cancelled',
      entityType: 'appointment',
      entityId: a.id,
      patientId: a.patient_id,
      before: { status: a.status },
      after: { status: 'cancelled', reason },
    });
    await emit(db, 'appointment.cancelled', { appointmentId: a.id });
  },

  /** Cancel + book in ONE transaction: if the new time is taken, the original appointment is kept. */
  async reschedule(actor: Actor, id: string, input: { startsAt: string; endsAt?: string; providerId?: string }) {
    const newId = await withConflictMetrics(() =>
      withTransaction(async (db) => {
        const a = await loadVisible(db, actor, id, true);
        if (actor.role === 'doctor') throw forbidden();
        if (a.status !== 'booked') throw new AppError(409, 'INVALID_TRANSITION', 'Only booked appointments can be rescheduled.');
        if (actor.role === 'patient' && new Date(a.starts_at).getTime() - Date.now() < env.PATIENT_CANCEL_CUTOFF_HOURS * 3_600_000)
          throw new AppError(422, 'CANCELLATION_WINDOW_PASSED', 'It is too late to reschedule online. Please call reception.');
        await this.markCancelled(db, actor, a, 'Rescheduled');
        const appt = await insertAppointment(
          db,
          actor,
          {
            patientId: a.patient_id,
            providerId: input.providerId ?? a.provider_id,
            startsAt: input.startsAt,
            endsAt: input.endsAt,
            type: a.type as BookInput['type'],
            reason: a.reason ?? undefined,
          },
          a.id,
        );
        return appt.id;
      }),
    );
    return this.get(actor, newId);
  },

  async checkIn(actor: Actor, id: string) {
    return withTransaction(async (db) => {
      const a = await loadVisible(db, actor, id, true);
      assertTransition(APPOINTMENT, 'appointment', a.status, 'checked_in');
      const start = new Date(a.starts_at).getTime();
      if (Date.now() < start - 2 * 3_600_000 || Date.now() > new Date(a.ends_at).getTime())
        throw new AppError(422, 'CHECK_IN_WINDOW', 'Check-in opens 2 hours before the appointment and closes when it ends.');
      await db.query(
        `UPDATE appointments SET status = 'checked_in', checked_in_at = now(), version = version + 1, updated_at = now() WHERE id = $1`,
        [id],
      );
      await logEvent(db, id, a.status, 'checked_in', actor.actorId);
      await recordAudit(db, actor, { action: 'appointment.checked_in', entityType: 'appointment', entityId: id, patientId: a.patient_id });
      return toAppointment(await loadVisible(db, actor, id));
    });
  },

  async noShow(actor: Actor, id: string) {
    return withTransaction(async (db) => {
      const a = await loadVisible(db, actor, id, true);
      assertTransition(APPOINTMENT, 'appointment', a.status, 'no_show');
      if (Date.now() < new Date(a.starts_at).getTime() + 15 * 60_000)
        throw new AppError(422, 'TOO_EARLY_FOR_NO_SHOW', 'A no-show can be recorded 15 minutes after the start time.');
      await db.query(`UPDATE appointments SET status = 'no_show', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
      await logEvent(db, id, a.status, 'no_show', actor.actorId);
      await recordAudit(db, actor, { action: 'appointment.no_show', entityType: 'appointment', entityId: id, patientId: a.patient_id });
      await emit(db, 'appointment.cancelled', { appointmentId: id }); // the slot may still be offered if it is in the future
      return toAppointment(await loadVisible(db, actor, id));
    });
  },

  async history(actor: Actor, id: string) {
    await loadVisible(pool, actor, id);
    const { rows } = await pool.query(
      `SELECT e.id, e.from_status, e.to_status, e.reason, e.created_at, u.full_name AS actor_name, u.role AS actor_role
         FROM appointment_events e LEFT JOIN users u ON u.id = e.actor_id WHERE e.appointment_id = $1 ORDER BY e.id`,
      [id],
    );
    return rows;
  },

  // ---------------------------------------------------------------- waiting list

  async joinWaitlist(
    actor: Actor,
    input: { patientId: string; departmentId: string; providerId?: string; earliestDate: string; latestDate: string; note?: string },
  ) {
    if (input.latestDate < input.earliestDate)
      throw new AppError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', {
        fields: { latestDate: ['Must be on or after the earliest date.'] },
      });
    return withTransaction(async (db) => {
      await patientFor(db, actor, input.patientId);
      const { rows } = await db.query(
        `INSERT INTO waitlist_entries (patient_id, department_id, provider_id, earliest_date, latest_date, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [
          input.patientId,
          input.departmentId,
          input.providerId ?? null,
          input.earliestDate,
          input.latestDate,
          input.note ?? null,
          actor.actorId,
        ],
      );
      await recordAudit(db, actor, {
        action: 'waitlist.joined',
        entityType: 'waitlist_entry',
        entityId: rows[0].id,
        patientId: input.patientId,
        after: input,
      });
      return rows[0];
    });
  },

  async listWaitlist(actor: Actor, status?: string) {
    const where = actor.role === 'patient' ? 'w.patient_id IN (SELECT id FROM patients WHERE user_id = $1)' : '$1::uuid IS NOT NULL';
    const { rows } = await pool.query(
      `SELECT w.*, p.mrn, p.given_name || ' ' || p.family_name AS patient_name, d.name AS department_name, u.full_name AS offered_provider_name
         FROM waitlist_entries w JOIN patients p ON p.id = w.patient_id JOIN departments d ON d.id = w.department_id
         LEFT JOIN users u ON u.id = w.offered_provider_id
        WHERE ${where} AND ($2::text IS NULL OR w.status = $2) ORDER BY w.created_at LIMIT 200`,
      [actor.actorId, status ?? null],
    );
    return rows;
  },

  async loadEntry(db: Db, actor: Actor, id: string) {
    const where = actor.role === 'patient' ? 'AND patient_id IN (SELECT id FROM patients WHERE user_id = $2)' : 'AND $2::uuid IS NOT NULL';
    const { rows } = await db.query(`SELECT * FROM waitlist_entries WHERE id = $1 ${where} FOR UPDATE`, [id, actor.actorId]);
    if (!rows[0]) throw notFound('Waiting list entry');
    return rows[0];
  },

  /** Accepting an offer books the offered slot. If someone else took it meanwhile, the entry goes back to waiting. */
  async acceptOffer(actor: Actor, id: string) {
    try {
      const apptId = await withTransaction(async (db) => {
        const w = await this.loadEntry(db, actor, id);
        if (w.status !== 'offered') throw new AppError(409, 'NO_ACTIVE_OFFER', 'There is no open offer on this entry.');
        if (new Date(w.offer_expires_at) < new Date()) throw new AppError(409, 'OFFER_EXPIRED', 'This offer has expired.');
        const appt = await insertAppointment(db, actor, {
          patientId: w.patient_id,
          providerId: w.offered_provider_id,
          startsAt: new Date(w.offered_starts_at).toISOString(),
          endsAt: new Date(w.offered_ends_at).toISOString(),
        });
        await db.query(`UPDATE waitlist_entries SET status = 'booked', booked_appointment_id = $2, updated_at = now() WHERE id = $1`, [
          id,
          appt.id,
        ]);
        await recordAudit(db, actor, {
          action: 'waitlist.offer_accepted',
          entityType: 'waitlist_entry',
          entityId: id,
          patientId: w.patient_id,
          after: { appointmentId: appt.id },
        });
        return appt.id;
      });
      return this.get(actor, apptId);
    } catch (err) {
      const e = err as AppError & { code?: string };
      if (e.code === '23P01' || e.code === 'APPOINTMENT_CONFLICT' || e.code === 'PATIENT_DOUBLE_BOOKED') {
        await pool.query(
          `UPDATE waitlist_entries SET status = 'waiting', offered_provider_id = NULL, offered_starts_at = NULL, offered_ends_at = NULL, offer_expires_at = NULL, updated_at = now()
            WHERE id = $1 AND status = 'offered'`,
          [id],
        );
        throw new AppError(409, 'OFFER_NO_LONGER_AVAILABLE', 'That slot was taken in the meantime. You are still on the waiting list.');
      }
      throw err;
    }
  },

  async leaveWaitlist(actor: Actor, id: string) {
    return withTransaction(async (db) => {
      const w = await this.loadEntry(db, actor, id);
      if (!['waiting', 'offered'].includes(w.status)) throw new AppError(409, 'INVALID_TRANSITION', 'This entry is already closed.');
      const { rows } = await db.query(`UPDATE waitlist_entries SET status = 'cancelled', updated_at = now() WHERE id = $1 RETURNING *`, [
        id,
      ]);
      await recordAudit(db, actor, { action: 'waitlist.left', entityType: 'waitlist_entry', entityId: id, patientId: w.patient_id });
      if (w.status === 'offered')
        await emit(db, 'appointment.cancelled', {
          slot: {
            providerId: w.offered_provider_id,
            startsAt: w.offered_starts_at,
            endsAt: w.offered_ends_at,
            departmentId: w.department_id,
          },
        });
      return rows[0];
    });
  },
};

// ---------------------------------------------------------------- background jobs (idempotent)

/** A freed slot is offered to the longest-waiting matching patient. Running twice offers it once. */
export async function offerFreedSlot(data: {
  appointmentId?: string;
  slot?: { providerId: string; startsAt: string; endsAt: string; departmentId: string };
}) {
  return withTransaction(async (db) => {
    let slot = data.slot;
    let excludePatient: string | null = null;
    if (data.appointmentId) {
      const { rows } = await db.query(
        'SELECT provider_id, starts_at, ends_at, department_id, patient_id, timezone FROM appointments WHERE id = $1',
        [data.appointmentId],
      );
      const a = rows[0];
      if (!a) return { skipped: 'missing' };
      slot = { providerId: a.provider_id, startsAt: a.starts_at, endsAt: a.ends_at, departmentId: a.department_id };
      excludePatient = a.patient_id;
    }
    if (!slot || new Date(slot.startsAt).getTime() < Date.now() + 30 * 60_000) return { skipped: 'past_or_too_soon' };
    // Still free? (someone may have booked it directly)
    const taken = await db.query(
      `SELECT 1 FROM appointments WHERE provider_id = $1 AND status IN ('booked', 'checked_in', 'in_progress') AND tstzrange(starts_at, ends_at) && tstzrange($2, $3)
       UNION ALL SELECT 1 FROM waitlist_entries WHERE status = 'offered' AND offered_provider_id = $1 AND offered_starts_at = $2`,
      [slot.providerId, slot.startsAt, slot.endsAt],
    );
    if (taken.rowCount) return { skipped: 'taken_or_offered' };
    const zone =
      (await db.query<{ timezone: string }>('SELECT timezone FROM staff_profiles WHERE user_id = $1', [slot.providerId])).rows[0]
        ?.timezone ?? 'UTC';
    const localDate = DateTime.fromJSDate(new Date(slot.startsAt), { zone }).toISODate();
    const { rows } = await db.query<{ id: string; patient_id: string }>(
      `SELECT w.id, w.patient_id FROM waitlist_entries w
        WHERE w.status = 'waiting' AND w.department_id = $1 AND (w.provider_id IS NULL OR w.provider_id = $2)
          AND $3::date BETWEEN w.earliest_date AND w.latest_date AND w.patient_id IS DISTINCT FROM $4
          AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_id = w.patient_id AND a.status IN ('booked', 'checked_in')
                           AND tstzrange(a.starts_at, a.ends_at) && tstzrange($5, $6))
        ORDER BY w.created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [slot.departmentId, slot.providerId, localDate, excludePatient, slot.startsAt, slot.endsAt],
    );
    const w = rows[0];
    if (!w) return { offered: false };
    await db.query(
      `UPDATE waitlist_entries SET status = 'offered', offered_provider_id = $2, offered_starts_at = $3, offered_ends_at = $4,
              offer_expires_at = now() + make_interval(mins => $5), updated_at = now() WHERE id = $1`,
      [w.id, slot.providerId, slot.startsAt, slot.endsAt, env.WAITLIST_OFFER_MINUTES],
    );
    await notifyPatient(
      db,
      w.patient_id,
      'waitlist.offer',
      'An earlier appointment is available',
      `An appointment slot on ${formatLocal(slot.startsAt, zone)} is being held for you for ${env.WAITLIST_OFFER_MINUTES} minutes. Sign in to MediCore to accept it.`,
      `waitlist-offer:${w.id}:${new Date(slot.startsAt).toISOString()}`,
    );
    return { offered: true, entryId: w.id };
  });
}

/** Offers that were not accepted in time expire; the slot is then offered to the next patient. */
export async function expireWaitlistOffers() {
  const { rows } = await pool.query(
    `UPDATE waitlist_entries SET status = 'expired', updated_at = now() WHERE status = 'offered' AND offer_expires_at < now()
     RETURNING id, offered_provider_id, offered_starts_at, offered_ends_at, department_id`,
  );
  for (const r of rows)
    await offerFreedSlot({
      slot: { providerId: r.offered_provider_id, startsAt: r.offered_starts_at, endsAt: r.offered_ends_at, departmentId: r.department_id },
    });
  return rows.length;
}

/** Confirmation / cancellation messages. No clinical details are ever put in a message. */
export async function notifyAppointment(appointmentId: string, kind: 'booked' | 'cancelled' | 'reminder') {
  const { rows } = await pool.query(
    `SELECT a.id, a.patient_id, a.starts_at, a.timezone, a.status, u.full_name AS provider_name, d.name AS department_name
       FROM appointments a JOIN users u ON u.id = a.provider_id JOIN departments d ON d.id = a.department_id WHERE a.id = $1`,
    [appointmentId],
  );
  const a = rows[0];
  if (!a) return { skipped: true };
  const when = formatLocal(a.starts_at, a.timezone);
  const text = {
    booked: ['Appointment confirmed', `Your appointment with ${a.provider_name} (${a.department_name}) is confirmed for ${when}.`],
    cancelled: [
      'Appointment cancelled',
      `Your appointment with ${a.provider_name} on ${when} has been cancelled. Sign in to MediCore to book another time.`,
    ],
    reminder: ['Appointment reminder', `Reminder: you have an appointment with ${a.provider_name} (${a.department_name}) on ${when}.`],
  }[kind];
  await withTransaction((db) => notifyPatient(db, a.patient_id, `appointment.${kind}`, text[0]!, text[1]!, `appointment-${kind}:${a.id}`));
  return { queued: true };
}

/** Reminders for appointments starting in the next 23–25 hours (dedupe key makes the hourly run safe). */
export async function queueReminders() {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM appointments WHERE status = 'booked' AND starts_at BETWEEN now() + interval '23 hours' AND now() + interval '25 hours'`,
  );
  for (const r of rows) await notifyAppointment(r.id, 'reminder');
  return rows.length;
}

export async function notifyPatient(db: Db, patientId: string, template: string, subject: string, body: string, dedupeKey: string) {
  const { rows } = await db.query<{ email: string | null; phone: string | null; user_id: string | null }>(
    'SELECT email, phone, user_id FROM patients WHERE id = $1',
    [patientId],
  );
  const p = rows[0];
  if (!p) return null;
  return queueNotification(db, {
    patientId,
    userId: p.user_id,
    channel: p.email || !p.phone ? 'email' : 'sms',
    template,
    subject,
    body,
    dedupeKey,
  });
}
