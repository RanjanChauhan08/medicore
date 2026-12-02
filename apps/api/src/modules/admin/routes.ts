/**
 * Hospital administration: staff accounts and roles, the audit trail, record-access monitoring,
 * failed background jobs and notification delivery. Administrators never see clinical content.
 */
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { actor } from '../../lib/context.js';
import { randomToken } from '../../lib/crypto.js';
import { AppError, notFound } from '../../lib/errors.js';
import { sendData, sendPage } from '../../lib/http.js';
import { decodeCursor, pageQuerySchema, paginate } from '../../lib/pagination.js';
import { permissionMatrix, ROLES, STAFF_ROLES } from '../../lib/permissions.js';
import { idParams, phone, timezone, uuid } from '../../lib/validation.js';
import { retryFailedJob } from '../../jobs/failed-jobs.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';

export const adminRoutes = Router();

adminRoutes.get('/permissions', requirePermission('users:manage'), (_req, res) =>
  sendData(res, { roles: ROLES, permissions: permissionMatrix() }),
);

adminRoutes.get(
  '/users',
  requirePermission('users:manage'),
  validate({ query: z.object({ role: z.enum(ROLES).optional() }) }),
  async (req, res) => {
    const { rows } = await pool.query(
      `SELECT u.id, u.email, u.full_name AS name, u.role, u.mfa_enabled, u.disabled_at, u.locked_until, u.created_at,
            sp.title, sp.specialty, d.name AS department_name
       FROM users u LEFT JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN departments d ON d.id = sp.department_id
      WHERE ($1::text IS NULL OR u.role = $1) ORDER BY u.role, u.full_name LIMIT 500`,
      [(req.valid.query as { role?: string }).role ?? null],
    );
    sendData(res, rows);
  },
);

export const staffSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().min(2).max(120),
  phone: phone.optional(),
  role: z.enum(STAFF_ROLES as [string, ...string[]]),
  departmentId: uuid.optional(),
  title: z.string().trim().max(60).optional(),
  specialty: z.string().trim().max(80).optional(),
  timezone: timezone.default('Asia/Kolkata'),
});

/** Creates a staff account with MFA on and a one-time temporary password (shown once, never stored). */
adminRoutes.post('/users', requirePermission('users:manage'), requireRecentReauth, validate({ body: staffSchema }), async (req, res) => {
  const b = req.valid.body as z.infer<typeof staffSchema>;
  const temporaryPassword = `Tmp-${randomToken(9)}9a`;
  const user = await withTransaction(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO users (email, full_name, phone, password_hash, role, mfa_enabled) VALUES ($1, $2, $3, $4, $5, true) RETURNING id, email, full_name AS name, role`,
      [b.email, b.name, b.phone ?? null, await bcrypt.hash(temporaryPassword, 12), b.role],
    );
    await db.query('INSERT INTO staff_profiles (user_id, department_id, title, specialty, timezone) VALUES ($1, $2, $3, $4, $5)', [
      rows[0].id,
      b.departmentId ?? null,
      b.title ?? null,
      b.specialty ?? null,
      b.timezone,
    ]);
    await recordAudit(db, actor(req), {
      action: 'user.created',
      entityType: 'user',
      entityId: rows[0].id,
      after: { email: b.email, role: b.role },
    });
    return rows[0];
  });
  sendData(res, { ...user, temporaryPassword }, 201);
});

/** Role changes and disabling are sensitive: password re-entry is required and every change is audited. */
adminRoutes.patch(
  '/users/:id',
  requirePermission('users:manage'),
  requireRecentReauth,
  validate({
    params: idParams,
    body: z
      .object({ role: z.enum(STAFF_ROLES as [string, ...string[]]).optional(), disabled: z.boolean().optional() })
      .refine((b) => Object.keys(b).length > 0, 'Nothing to change.'),
  }),
  async (req, res) => {
    const id = (req.valid.params as { id: string }).id;
    const b = req.valid.body as { role?: string; disabled?: boolean };
    if (id === req.auth!.userId)
      throw new AppError(422, 'CANNOT_CHANGE_SELF', 'You cannot change your own role or disable your own account.');
    const out = await withTransaction(async (db) => {
      const { rows } = await db.query('SELECT id, role, disabled_at FROM users WHERE id = $1 FOR UPDATE', [id]);
      const u = rows[0];
      if (!u) throw notFound('User');
      if (u.role === 'patient') throw new AppError(422, 'NOT_STAFF', 'Patient portal accounts are not managed here.');
      const { rows: updated } = await db.query(
        `UPDATE users SET role = coalesce($2, role), disabled_at = CASE WHEN $3::boolean IS NULL THEN disabled_at WHEN $3 THEN now() ELSE NULL END
          WHERE id = $1 RETURNING id, email, full_name AS name, role, disabled_at`,
        [id, b.role ?? null, b.disabled ?? null],
      );
      // A role change or disable ends the user's sessions, so new rights apply at once.
      await db.query(`UPDATE sessions SET revoked_at = now(), revoke_reason = 'access_changed' WHERE user_id = $1 AND revoked_at IS NULL`, [
        id,
      ]);
      if (b.role && b.role !== u.role)
        await db.query(`UPDATE care_team_members SET ends_at = now() WHERE user_id = $1 AND (ends_at IS NULL OR ends_at > now())`, [id]);
      await recordAudit(db, actor(req), {
        action: 'user.access_changed',
        entityType: 'user',
        entityId: id,
        before: { role: u.role, disabled: Boolean(u.disabled_at) },
        after: b,
      });
      return updated[0];
    });
    sendData(res, out);
  },
);

const auditQuery = pageQuerySchema.extend({
  action: z
    .string()
    .regex(/^[a-z_.]+$/)
    .max(60)
    .optional(),
  actorId: uuid.optional(),
  patientId: uuid.optional(),
  entityType: z
    .string()
    .regex(/^[a-z_]+$/)
    .max(40)
    .optional(),
});

adminRoutes.get('/audit', requirePermission('audit:read'), validate({ query: auditQuery }), async (req, res) => {
  const q = req.valid.query as z.infer<typeof auditQuery>;
  const params: unknown[] = [];
  const where: string[] = [];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (q.action) add(`a.action LIKE ? || '%'`, q.action);
  if (q.actorId) add('a.actor_id = ?', q.actorId);
  if (q.patientId) add('a.patient_id = ?', q.patientId);
  if (q.entityType) add('a.entity_type = ?', q.entityType);
  const cursor = decodeCursor(q.cursor);
  if (cursor) {
    params.push(cursor.createdAt, Number(cursor.id));
    where.push(`(a.created_at, a.id) < ($${params.length - 1}::timestamptz, $${params.length})`);
  }
  params.push(q.limit + 1);
  const { rows } = await pool.query(
    `SELECT a.id, a.created_at, a.created_at::text AS cursor_ts, a.action, a.entity_type, a.entity_id, a.patient_id, a.actor_role, a.request_id, a.after,
            u.full_name AS actor_name
       FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY a.created_at DESC, a.id DESC LIMIT $${params.length}`,
    params,
  );
  const page = paginate(rows, q.limit);
  sendPage(res, page.items, page.nextCursor);
});

/** Hospital-wide record-access log (who looked at which record, on what basis), newest first. */
adminRoutes.get(
  '/access-log',
  requirePermission('audit:read'),
  validate({
    query: pageQuerySchema.extend({
      outcome: z.enum(['allowed', 'denied']).optional(),
      actorId: uuid.optional(),
      basis: z.string().max(20).optional(),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query as { outcome?: string; actorId?: string; basis?: string; limit: number; cursor?: string };
    const cursor = decodeCursor(q.cursor);
    const { rows } = await pool.query(
      `SELECT l.id, l.created_at, l.created_at::text AS cursor_ts, l.patient_id, p.mrn, l.resource, l.basis, l.outcome, l.actor_role, u.full_name AS actor_name, l.request_id
         FROM record_access_log l JOIN patients p ON p.id = l.patient_id LEFT JOIN users u ON u.id = l.actor_id
        WHERE ($1::text IS NULL OR l.outcome = $1) AND ($2::uuid IS NULL OR l.actor_id = $2) AND ($3::text IS NULL OR l.basis = $3)
          AND ($4::timestamptz IS NULL OR (l.created_at, l.id) < ($4::timestamptz, $5::bigint))
        ORDER BY l.created_at DESC, l.id DESC LIMIT $6`,
      [q.outcome ?? null, q.actorId ?? null, q.basis ?? null, cursor?.createdAt ?? null, cursor ? Number(cursor.id) : null, q.limit + 1],
    );
    const page = paginate(rows, q.limit);
    sendPage(res, page.items, page.nextCursor);
  },
);

/**
 * Security signal for the "unauthorized record access" incident: staff with repeated denied attempts
 * in the window, and all break-glass uses (each must be justified).
 */
adminRoutes.get(
  '/security/summary',
  requirePermission('audit:read'),
  validate({
    query: z.object({
      hours: z.coerce.number().int().min(1).max(720).default(24),
      threshold: z.coerce.number().int().min(1).max(100).default(5),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query as { hours: number; threshold: number };
    const [denied, breakGlass] = await Promise.all([
      pool.query(
        `SELECT l.actor_id, u.full_name AS actor_name, l.actor_role, count(*)::int AS denied, count(DISTINCT l.patient_id)::int AS distinct_patients,
                min(l.created_at) AS first_at, max(l.created_at) AS last_at, count(*) >= $2 AS suspicious
           FROM record_access_log l LEFT JOIN users u ON u.id = l.actor_id
          WHERE l.outcome = 'denied' AND l.created_at > now() - make_interval(hours => $1)
          GROUP BY l.actor_id, u.full_name, l.actor_role ORDER BY denied DESC LIMIT 50`,
        [q.hours, q.threshold],
      ),
      pool.query(
        `SELECT ct.id, ct.created_at, ct.ends_at, ct.reason, p.mrn, u.full_name AS actor_name, u.role AS actor_role
           FROM care_team_members ct JOIN users u ON u.id = ct.user_id JOIN patients p ON p.id = ct.patient_id
          WHERE ct.relationship = 'break_glass' AND ct.created_at > now() - make_interval(hours => $1) ORDER BY ct.created_at DESC`,
        [q.hours],
      ),
    ]);
    sendData(res, { windowHours: q.hours, threshold: q.threshold, deniedByActor: denied.rows, breakGlass: breakGlass.rows });
  },
);

adminRoutes.get('/jobs/failed', requirePermission('jobs:manage'), async (_req, res) => {
  const { rows } = await pool.query(
    'SELECT id, queue, job_id, job_name, error, attempts, failed_at, retried_at FROM failed_jobs ORDER BY failed_at DESC LIMIT 100',
  );
  sendData(res, rows);
});

adminRoutes.post('/jobs/failed/:id/retry', requirePermission('jobs:manage'), validate({ params: idParams }), async (req, res) => {
  const id = (req.valid.params as { id: string }).id;
  const out = await retryFailedJob(id);
  if (!out) throw notFound('Failed job');
  await recordAudit(pool, actor(req), { action: 'job.retried', entityType: 'failed_job', entityId: id, after: out });
  sendData(res, out);
});

/** Notification delivery health: queued too long (delayed), failed, suppressed by consent. */
adminRoutes.get('/notifications', requirePermission('jobs:manage'), async (_req, res) => {
  const [summary, delayed] = await Promise.all([
    pool.query(
      `SELECT status, channel, count(*)::int AS n FROM notifications WHERE created_at > now() - interval '7 days' GROUP BY status, channel ORDER BY status, channel`,
    ),
    pool.query(
      `SELECT id, channel, template, status, attempts, last_error, created_at, extract(epoch FROM now() - created_at)::int AS age_seconds
         FROM notifications WHERE status = 'queued' AND created_at < now() - make_interval(secs => $1) ORDER BY created_at LIMIT 100`,
      [env.NOTIFICATION_DELAY_ALERT_SECONDS],
    ),
  ]);
  const backlog = await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM outbox_events WHERE dispatched_at IS NULL');
  sendData(res, {
    delayThresholdSeconds: env.NOTIFICATION_DELAY_ALERT_SECONDS,
    summary: summary.rows,
    delayed: delayed.rows,
    outboxBacklog: backlog.rows[0]!.n,
  });
});
