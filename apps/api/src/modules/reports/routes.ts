/**
 * Operational reports for hospital administrators. The API gathers de-identified rows (no names, MRNs,
 * contact details or diagnoses) and the Python analytics service does the statistics. Reports never
 * contain clinical content and are read-only.
 */
import { Router } from 'express';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { callAnalytics } from '../../lib/analytics.js';
import { sendData } from '../../lib/http.js';
import { isoDate } from '../../lib/validation.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

export const reportRoutes = Router();

const MAX_DAYS = 366;

const periodQuery = z
  .object({ from: isoDate, to: isoDate })
  .refine((p) => p.to >= p.from, { message: "'to' must be on or after 'from'.", path: ['to'] })
  .refine((p) => DateTime.fromISO(p.to).diff(DateTime.fromISO(p.from), 'days').days <= MAX_DAYS, {
    message: 'The period can be at most one year.',
    path: ['to'],
  });
type Period = z.infer<typeof periodQuery>;

/** UTC bounds of a period: from the start of `from` to the end of `to` (inclusive day range). */
const bounds = (p: Period) => [`${p.from}T00:00:00Z`, DateTime.fromISO(p.to, { zone: 'utc' }).plus({ days: 1 }).toISO()!];

reportRoutes.use(requirePermission('reports:read'));

reportRoutes.get('/utilization', validate({ query: periodQuery }), async (req, res) => {
  const period = req.valid.query as Period;
  const [start, end] = bounds(period);
  const appts = await pool.query(
    `SELECT a.provider_id::text AS "providerId", u.full_name AS "providerName", d.name AS department, a.status,
            GREATEST(1, LEAST(240, ROUND(EXTRACT(EPOCH FROM (a.ends_at - a.starts_at)) / 60)))::int AS minutes
       FROM appointments a JOIN users u ON u.id = a.provider_id JOIN departments d ON d.id = a.department_id
      WHERE a.starts_at >= $1 AND a.starts_at < $2`,
    [start, end],
  );
  const rules = await pool.query(
    `SELECT provider_id::text AS provider_id, weekday, start_time::text, end_time::text, timezone FROM provider_schedules`,
  );
  const blocks = await pool.query(
    `SELECT provider_id::text AS provider_id,
            SUM(EXTRACT(EPOCH FROM (LEAST(ends_at, $2::timestamptz) - GREATEST(starts_at, $1::timestamptz))) / 60) AS minutes
       FROM schedule_blocks WHERE starts_at < $2 AND ends_at > $1 GROUP BY provider_id`,
    [start, end],
  );
  // Scheduled minutes: each working block on each date of the period, measured in real elapsed time in the
  // provider's zone (a daylight-saving day is shorter or longer), minus blocked time.
  const capacity = new Map<string, number>();
  for (const r of rules.rows as { provider_id: string; weekday: number; start_time: string; end_time: string; timezone: string }[]) {
    for (let d = DateTime.fromISO(period.from, { zone: r.timezone }); d.toISODate()! <= period.to; d = d.plus({ days: 1 })) {
      if (d.weekday !== r.weekday) continue;
      const open = DateTime.fromISO(`${d.toISODate()}T${r.start_time.slice(0, 5)}`, { zone: r.timezone });
      const close = DateTime.fromISO(`${d.toISODate()}T${r.end_time.slice(0, 5)}`, { zone: r.timezone });
      if (!open.isValid || !close.isValid || close <= open) continue;
      capacity.set(r.provider_id, (capacity.get(r.provider_id) ?? 0) + close.diff(open, 'minutes').minutes);
    }
  }
  for (const b of blocks.rows as { provider_id: string; minutes: string }[]) {
    capacity.set(b.provider_id, Math.max(0, (capacity.get(b.provider_id) ?? 0) - Number(b.minutes)));
  }
  const data = await callAnalytics(
    '/v1/reports/utilization',
    {
      period,
      appointments: appts.rows,
      capacity: [...capacity].map(([providerId, m]) => ({ providerId, availableMinutes: Math.round(m) })),
    },
    req.auth!.userId,
    req.requestId,
  );
  sendData(res, data);
});

reportRoutes.get('/wait-times', validate({ query: periodQuery }), async (req, res) => {
  const period = req.valid.query as Period;
  const [start, end] = bounds(period);
  const { rows } = await pool.query(
    `SELECT d.name AS department, a.starts_at AS "scheduledStart", a.checked_in_at AS "checkedInAt", e.started_at AS "seenAt"
       FROM appointments a JOIN departments d ON d.id = a.department_id
       LEFT JOIN encounters e ON e.appointment_id = a.id
      WHERE a.starts_at >= $1 AND a.starts_at < $2 AND a.status IN ('checked_in', 'in_progress', 'completed')`,
    [start, end],
  );
  const data = await callAnalytics('/v1/reports/wait-times', { period, visits: rows }, req.auth!.userId, req.requestId);
  sendData(res, data);
});

reportRoutes.get('/lab-turnaround', validate({ query: periodQuery }), async (req, res) => {
  const period = req.valid.query as Period;
  const [start, end] = bounds(period);
  const { rows } = await pool.query(
    `SELECT o.test_code AS "testCode", t.name AS "testName", o.priority, o.status, t.turnaround_hours AS "targetHours",
            o.created_at AS "orderedAt", o.collected_at AS "collectedAt", o.resulted_at AS "resultedAt", o.verified_at AS "verifiedAt"
       FROM lab_orders o JOIN lab_tests t ON t.code = o.test_code
      WHERE o.created_at >= $1 AND o.created_at < $2 AND o.status <> 'cancelled'`,
    [start, end],
  );
  const data = await callAnalytics(
    '/v1/reports/lab-turnaround',
    { period, asOf: new Date().toISOString(), orders: rows },
    req.auth!.userId,
    req.requestId,
  );
  sendData(res, data);
});

reportRoutes.get(
  '/population',
  validate({ query: z.object({ minCellSize: z.coerce.number().int().min(3).max(20).default(5) }) }),
  async (req, res) => {
    const { minCellSize } = req.valid.query as { minCellSize: number };
    // Only age, sex, city and a visit count leave the database: no names, MRNs, contact details or diagnoses.
    const { rows } = await pool.query(
      `SELECT date_part('year', age(p.date_of_birth))::int AS "ageYears", p.sex, COALESCE(NULLIF(trim(p.city), ''), 'Unknown') AS city,
              (SELECT count(*) FROM encounters e WHERE e.patient_id = p.id)::int AS visits
         FROM patients p`,
    );
    const data = await callAnalytics('/v1/reports/population', { patients: rows, minCellSize }, req.auth!.userId, req.requestId);
    sendData(res, data);
  },
);
