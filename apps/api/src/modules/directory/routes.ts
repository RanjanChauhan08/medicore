/** Departments, providers (doctors), their weekly working hours, blocked time and bookable slots. */
import { Router } from 'express';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { actor } from '../../lib/context.js';
import { AppError, notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { availableSlots, type ScheduleRule } from '../../lib/schedule.js';
import { idParams, instant, isoDate, reason, timezone, uuid } from '../../lib/validation.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

export const directoryRoutes = Router();

directoryRoutes.get('/departments', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT d.id, d.code, d.name, d.timezone, count(sp.user_id) FILTER (WHERE u.role = 'doctor')::int AS doctors
       FROM departments d LEFT JOIN staff_profiles sp ON sp.department_id = d.id LEFT JOIN users u ON u.id = sp.user_id AND u.disabled_at IS NULL
      GROUP BY d.id ORDER BY d.name`,
  );
  sendData(res, rows);
});

directoryRoutes.post(
  '/departments',
  requirePermission('departments:manage'),
  validate({
    body: z.object({ code: z.string().regex(/^[A-Z]{2,10}$/, '2–10 capital letters.'), name: z.string().trim().min(2).max(80), timezone }),
  }),
  async (req, res) => {
    const b = req.valid.body as { code: string; name: string; timezone: string };
    const row = await withTransaction(async (db) => {
      const { rows } = await db.query('INSERT INTO departments (code, name, timezone) VALUES ($1, $2, $3) RETURNING *', [
        b.code,
        b.name,
        b.timezone,
      ]);
      await recordAudit(db, actor(req), { action: 'department.created', entityType: 'department', entityId: rows[0].id, after: b });
      return rows[0];
    });
    sendData(res, row, 201);
  },
);

/** Public directory of doctors (and nurses for staff): no patient data. */
directoryRoutes.get(
  '/providers',
  validate({ query: z.object({ departmentId: uuid.optional(), role: z.enum(['doctor', 'nurse']).default('doctor') }) }),
  async (req, res) => {
    const q = req.valid.query as { departmentId?: string; role: string };
    const { rows } = await pool.query(
      `SELECT u.id, u.full_name AS name, u.role, sp.title, sp.specialty, sp.timezone, d.id AS department_id, d.name AS department_name
         FROM users u JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN departments d ON d.id = sp.department_id
        WHERE u.role = $1 AND u.disabled_at IS NULL AND ($2::uuid IS NULL OR sp.department_id = $2) ORDER BY u.full_name`,
      [q.role, q.departmentId ?? null],
    );
    sendData(res, rows);
  },
);

async function providerRules(providerId: string) {
  const { rows } = await pool.query<ScheduleRule & { id: string; department_id: string }>(
    `SELECT id, department_id, weekday, start_time::text, end_time::text, slot_minutes, timezone FROM provider_schedules WHERE provider_id = $1 ORDER BY weekday, start_time`,
    [providerId],
  );
  return rows;
}

directoryRoutes.get('/providers/:id/schedule', validate({ params: idParams }), async (req, res) => {
  const id = (req.valid.params as { id: string }).id;
  const [rules, blocks] = await Promise.all([
    providerRules(id),
    pool.query('SELECT id, starts_at, ends_at, reason FROM schedule_blocks WHERE provider_id = $1 AND ends_at > now() ORDER BY starts_at', [
      id,
    ]),
  ]);
  sendData(res, { rules, blocks: blocks.rows });
});

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour).');
export const scheduleSchema = z.object({
  departmentId: uuid,
  timezone,
  rules: z
    .array(
      z
        .object({
          weekday: z.number().int().min(1).max(7),
          startTime: hhmm,
          endTime: hhmm,
          slotMinutes: z.union([z.literal(10), z.literal(15), z.literal(20), z.literal(30), z.literal(45), z.literal(60)]),
        })
        .refine((r) => r.endTime > r.startTime, { message: 'End time must be after start time.', path: ['endTime'] }),
    )
    .max(21),
});

/** Replaces a doctor's weekly working hours. Existing appointments are not moved; overlapping rules are rejected by the database. */
directoryRoutes.put(
  '/providers/:id/schedule',
  requirePermission('schedules:manage'),
  validate({ params: idParams, body: scheduleSchema }),
  async (req, res) => {
    const id = (req.valid.params as { id: string }).id;
    const b = req.valid.body as z.infer<typeof scheduleSchema>;
    const rules = await withTransaction(async (db) => {
      const p = await db.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'doctor'`, [id]);
      if (!p.rowCount) throw notFound('Doctor');
      const before = await db.query(
        'SELECT weekday, start_time::text, end_time::text, slot_minutes FROM provider_schedules WHERE provider_id = $1',
        [id],
      );
      await db.query('DELETE FROM provider_schedules WHERE provider_id = $1', [id]);
      for (const r of b.rules)
        await db.query(
          `INSERT INTO provider_schedules (provider_id, department_id, weekday, start_time, end_time, slot_minutes, timezone) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [id, b.departmentId, r.weekday, r.startTime, r.endTime, r.slotMinutes, b.timezone],
        );
      await recordAudit(db, actor(req), {
        action: 'schedule.replaced',
        entityType: 'provider_schedule',
        entityId: id,
        before: before.rows,
        after: b,
      });
      return b.rules.length;
    });
    sendData(res, { rules });
  },
);

directoryRoutes.post(
  '/providers/:id/blocks',
  requirePermission('schedules:manage'),
  validate({ params: idParams, body: z.object({ startsAt: instant, endsAt: instant, reason }) }),
  async (req, res) => {
    const id = (req.valid.params as { id: string }).id;
    const b = req.valid.body as { startsAt: string; endsAt: string; reason: string };
    if (new Date(b.endsAt) <= new Date(b.startsAt))
      throw new AppError(400, 'VALIDATION_ERROR', 'Please check the highlighted fields.', {
        fields: { endsAt: ['End must be after start.'] },
      });
    const row = await withTransaction(async (db) => {
      const { rows } = await db.query(
        `INSERT INTO schedule_blocks (provider_id, starts_at, ends_at, reason, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, starts_at, ends_at, reason`,
        [id, b.startsAt, b.endsAt, b.reason, req.auth!.userId],
      );
      const clashes = await db.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM appointments WHERE provider_id = $1 AND status IN ('booked', 'checked_in') AND tstzrange(starts_at, ends_at) && tstzrange($2, $3)`,
        [id, b.startsAt, b.endsAt],
      );
      await recordAudit(db, actor(req), { action: 'schedule.blocked', entityType: 'schedule_block', entityId: rows[0].id, after: b });
      return { ...rows[0], existingAppointmentsToReschedule: clashes.rows[0]!.n };
    });
    sendData(res, row, 201);
  },
);

/** Bookable slots for one calendar date in the doctor's time zone (times returned in UTC and local). */
directoryRoutes.get('/providers/:id/availability', validate({ params: idParams, query: z.object({ date: isoDate }) }), async (req, res) => {
  const id = (req.valid.params as { id: string }).id;
  const { date } = req.valid.query as { date: string };
  const rules = await providerRules(id);
  if (!rules.length) {
    const exists = await pool.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'doctor'`, [id]);
    if (!exists.rowCount) throw notFound('Doctor');
  }
  const zone = rules[0]?.timezone ?? 'UTC';
  const day = DateTime.fromISO(date, { zone });
  if (day > DateTime.now().plus({ days: env.BOOKING_HORIZON_DAYS }))
    throw new AppError(422, 'BEYOND_BOOKING_HORIZON', `Appointments can be booked up to ${env.BOOKING_HORIZON_DAYS} days ahead.`);
  const from = day.startOf('day').toUTC().toISO();
  const to = day.endOf('day').toUTC().toISO();
  const busy = await pool.query(
    `SELECT starts_at, ends_at FROM appointments WHERE provider_id = $1 AND status IN ('booked', 'checked_in', 'in_progress') AND starts_at < $3 AND ends_at > $2
       UNION ALL SELECT starts_at, ends_at FROM schedule_blocks WHERE provider_id = $1 AND starts_at < $3 AND ends_at > $2`,
    [id, from, to],
  );
  sendData(res, { providerId: id, date, timezone: zone, slots: availableSlots(date, rules, busy.rows) });
});
