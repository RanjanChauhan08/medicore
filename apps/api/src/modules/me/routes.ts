import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { sendData } from '../../lib/http.js';
import { validate } from '../../middleware/validate.js';

export const meRoutes = Router();

meRoutes.get('/profile', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.full_name AS name, u.phone, u.role, u.mfa_enabled, sp.title, sp.specialty, sp.timezone, sp.department_id,
            d.name AS department_name, p.id AS patient_id, p.mrn
       FROM users u LEFT JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN departments d ON d.id = sp.department_id
       LEFT JOIN patients p ON p.user_id = u.id WHERE u.id = $1`,
    [req.auth!.userId],
  );
  sendData(res, rows[0]);
});

/** The sandbox outbox: every email and SMS MediCore "sent" to this user (or, for patients, their record). */
meRoutes.get(
  '/notifications',
  validate({ query: z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) }) }),
  async (req, res) => {
    const { limit } = req.valid.query as { limit: number };
    const { rows } = await pool.query(
      `SELECT n.id, n.channel, n.template, n.subject, n.body, n.status, n.created_at, n.sent_at FROM notifications n
      WHERE n.user_id = $1 OR n.patient_id IN (SELECT id FROM patients WHERE user_id = $1) ORDER BY n.created_at DESC LIMIT $2`,
      [req.auth!.userId, limit],
    );
    // One-time codes are masked here; they are only shown at the moment they are issued.
    sendData(
      res,
      rows.map((r) => ({ ...r, body: r.template.startsWith('mfa.') ? r.body.replace(/\b\d{6}\b/, '******') : r.body })),
    );
  },
);

/** Staff directory for care-team assignment (names and roles only). */
meRoutes.get('/colleagues', validate({ query: z.object({ role: z.enum(['doctor', 'nurse']) }) }), async (req, res) => {
  if (!['doctor', 'nurse'].includes(req.auth!.role)) return sendData(res, []);
  const { rows } = await pool.query(
    `SELECT u.id, u.full_name AS name, u.role, d.name AS department_name FROM users u LEFT JOIN staff_profiles sp ON sp.user_id = u.id
       LEFT JOIN departments d ON d.id = sp.department_id WHERE u.role = $1 AND u.disabled_at IS NULL ORDER BY u.full_name`,
    [(req.valid.query as { role: string }).role],
  );
  sendData(res, rows);
});
