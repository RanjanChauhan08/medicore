/** Invoices for finished encounters and simulated payments (no real money, no payment provider). */
import { Router } from 'express';
import { z } from 'zod';
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { requirePatientAccess } from '../../lib/access.js';
import { recordAudit } from '../../lib/audit.js';
import { actor, type Actor } from '../../lib/context.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { INVOICE, assertTransition } from '../../lib/state.js';
import { idParams, isoDate, reason, uuid } from '../../lib/validation.js';
import { requirePermission, requireRecentReauth } from '../../middleware/auth.js';
import { idempotent } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validate.js';
import { notifyPatient } from '../appointments/service.js';

/** Minor units (paise) to a decimal string without floating point. */
export const toAmount = (minor: number | string) => {
  const v = BigInt(minor);
  const neg = v < 0n;
  const a = neg ? -v : v;
  return `${neg ? '-' : ''}${a / 100n}.${(a % 100n).toString().padStart(2, '0')}`;
};

const view = (i: Record<string, unknown>, lines: unknown[] = [], payments: unknown[] = []) => ({
  id: i.id,
  invoiceNumber: i.invoice_number,
  patientId: i.patient_id,
  patientName: i.patient_name,
  mrn: i.mrn,
  encounterId: i.encounter_id,
  status: i.status,
  currency: i.currency,
  total: toAmount(i.total_minor as number),
  paid: toAmount(i.paid_minor as number),
  outstanding: toAmount((i.total_minor as number) - (i.paid_minor as number)),
  issuedAt: i.issued_at,
  dueDate: i.due_date,
  voidReason: i.void_reason,
  version: i.version,
  createdAt: i.created_at,
  lines,
  payments,
});

const SELECT = `SELECT i.*, p.mrn, p.given_name || ' ' || p.family_name AS patient_name FROM invoices i JOIN patients p ON p.id = i.patient_id`;

async function loadInvoice(db: Db, a: Actor, id: string, lock = false) {
  const { rows } = await db.query(`${SELECT} WHERE i.id = $1 ${lock ? 'FOR UPDATE OF i' : ''}`, [id]);
  const inv = rows[0];
  if (!inv) throw notFound('Invoice');
  if (a.role === 'patient') {
    await requirePatientAccess(a, inv.patient_id, 'billing', 'invoice');
    if (inv.status === 'draft') throw notFound('Invoice');
  } else if (a.role !== 'billing_officer') throw forbidden();
  return inv;
}

async function fullInvoice(db: Db, a: Actor, id: string) {
  const inv = await loadInvoice(db, a, id);
  const [lines, payments] = await Promise.all([
    db.query(
      'SELECT id, service_code, description, quantity, unit_price_minor, amount_minor FROM invoice_lines WHERE invoice_id = $1 ORDER BY id',
      [id],
    ),
    db.query('SELECT id, amount_minor, method, reference, created_at FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at', [
      id,
    ]),
  ]);
  return view(
    inv,
    lines.rows.map((l) => ({ ...l, unitPrice: toAmount(l.unit_price_minor), amount: toAmount(l.amount_minor) })),
    payments.rows.map((p) => ({ ...p, amount: toAmount(p.amount_minor) })),
  );
}

export const billingRoutes = Router();

billingRoutes.get('/service-catalog', requirePermission('billing:manage'), async (_req, res) => {
  const { rows } = await pool.query('SELECT code, description, price_minor, currency FROM service_catalog ORDER BY code');
  sendData(
    res,
    rows.map((r) => ({ ...r, price: toAmount(r.price_minor) })),
  );
});

/** Finished encounters not yet invoiced: date, department and doctor only (no clinical content). */
billingRoutes.get(
  '/billable-encounters',
  requirePermission('billing:manage'),
  validate({ query: z.object({ patientId: uuid.optional() }) }),
  async (req, res) => {
    const { patientId } = req.valid.query as { patientId?: string };
    const { rows } = await pool.query(
      `SELECT e.id, e.patient_id, p.mrn, p.given_name || ' ' || p.family_name AS patient_name, e.ended_at, d.name AS department_name, u.full_name AS provider_name
       FROM encounters e JOIN patients p ON p.id = e.patient_id JOIN departments d ON d.id = e.department_id JOIN users u ON u.id = e.provider_id
      WHERE e.status = 'finished' AND ($1::uuid IS NULL OR e.patient_id = $1)
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.encounter_id = e.id AND i.status <> 'void')
      ORDER BY e.ended_at DESC LIMIT 100`,
      [patientId ?? null],
    );
    sendData(res, rows);
  },
);

export const createInvoiceSchema = z.object({
  patientId: uuid,
  encounterId: uuid.optional(),
  dueDate: isoDate.optional(),
  lines: z
    .array(z.object({ serviceCode: z.string().regex(/^[A-Z0-9-]{3,20}$/), quantity: z.number().int().min(1).max(100) }))
    .min(1, 'Add at least one item.')
    .max(50),
});

billingRoutes.post(
  '/invoices',
  requirePermission('billing:manage'),
  validate({ body: createInvoiceSchema }),
  idempotent,
  async (req, res) => {
    const a = actor(req);
    const b = req.valid.body as z.infer<typeof createInvoiceSchema>;
    await requirePatientAccess(a, b.patientId, 'billing', 'invoice.create');
    const id = await withTransaction(async (db) => {
      if (b.encounterId) {
        const e = await db.query<{ status: string }>('SELECT status FROM encounters WHERE id = $1 AND patient_id = $2', [
          b.encounterId,
          b.patientId,
        ]);
        if (!e.rows[0]) throw new AppError(422, 'PATIENT_MISMATCH', 'The encounter does not belong to this patient.');
        if (e.rows[0].status !== 'finished') throw new AppError(422, 'ENCOUNTER_NOT_FINISHED', 'Only finished encounters can be invoiced.');
        const live = await db.query(`SELECT invoice_number FROM invoices WHERE encounter_id = $1 AND status <> 'void'`, [b.encounterId]);
        if (live.rows[0])
          throw new AppError(409, 'INVOICE_EXISTS', `Invoice ${live.rows[0].invoice_number} already covers this encounter.`);
      }
      const { rows } = await db.query<{ id: string }>(
        'INSERT INTO invoices (patient_id, encounter_id, due_date, created_by) VALUES ($1, $2, $3, $4) RETURNING id',
        [b.patientId, b.encounterId ?? null, b.dueDate ?? null, a.actorId],
      );
      const invoiceId = rows[0]!.id;
      let total = 0;
      for (const l of b.lines) {
        const svc = (
          await db.query<{ description: string; price_minor: number }>(
            'SELECT description, price_minor FROM service_catalog WHERE code = $1',
            [l.serviceCode],
          )
        ).rows[0];
        if (!svc) throw new AppError(422, 'UNKNOWN_SERVICE', `Unknown service code ${l.serviceCode}.`);
        const amount = Number(svc.price_minor) * l.quantity;
        total += amount;
        await db.query(
          'INSERT INTO invoice_lines (invoice_id, service_code, description, quantity, unit_price_minor, amount_minor) VALUES ($1, $2, $3, $4, $5, $6)',
          [invoiceId, l.serviceCode, svc.description, l.quantity, svc.price_minor, amount],
        );
      }
      await db.query('UPDATE invoices SET total_minor = $2 WHERE id = $1', [invoiceId, total]);
      await recordAudit(db, a, {
        action: 'invoice.created',
        entityType: 'invoice',
        entityId: invoiceId,
        patientId: b.patientId,
        after: { total, lines: b.lines },
      });
      return invoiceId;
    });
    sendData(res, await fullInvoice(pool, a, id), 201);
  },
);

billingRoutes.get(
  '/invoices',
  validate({ query: z.object({ status: z.enum(['draft', 'issued', 'paid', 'void']).optional(), patientId: uuid.optional() }) }),
  async (req, res) => {
    const a = actor(req);
    const q = req.valid.query as { status?: string; patientId?: string };
    let where: string;
    if (a.role === 'patient') where = `i.patient_id IN (SELECT id FROM patients WHERE user_id = $1) AND i.status <> 'draft'`;
    else if (a.role === 'billing_officer') where = '$1::uuid IS NOT NULL';
    else throw forbidden();
    const { rows } = await pool.query(
      `${SELECT} WHERE ${where} AND ($2::text IS NULL OR i.status = $2) AND ($3::uuid IS NULL OR i.patient_id = $3) ORDER BY i.created_at DESC LIMIT 200`,
      [a.actorId, q.status ?? null, q.patientId ?? null],
    );
    sendData(
      res,
      rows.map((r) => view(r)),
    );
  },
);

billingRoutes.get('/invoices/:id', validate({ params: idParams }), async (req, res) => {
  sendData(res, await fullInvoice(pool, actor(req), (req.valid.params as { id: string }).id));
});

billingRoutes.post('/invoices/:id/issue', requirePermission('billing:manage'), validate({ params: idParams }), async (req, res) => {
  const a = actor(req);
  const id = (req.valid.params as { id: string }).id;
  await withTransaction(async (db) => {
    const inv = await loadInvoice(db, a, id, true);
    assertTransition(INVOICE, 'invoice', inv.status, 'issued');
    if (Number(inv.total_minor) <= 0) throw new AppError(422, 'EMPTY_INVOICE', 'An invoice must have a positive total to be issued.');
    await db.query(
      `UPDATE invoices SET status = 'issued', issued_at = now(), due_date = coalesce(due_date, current_date + 30), version = version + 1, updated_at = now() WHERE id = $1`,
      [id],
    );
    await recordAudit(db, a, { action: 'invoice.issued', entityType: 'invoice', entityId: id, patientId: inv.patient_id });
    await notifyPatient(
      db,
      inv.patient_id,
      'invoice.issued',
      `Invoice ${inv.invoice_number}`,
      `Invoice ${inv.invoice_number} for ${toAmount(inv.total_minor)} ${inv.currency} is ready. Sign in to MediCore to view it. (Simulated billing)`,
      `invoice-issued:${id}`,
    );
  });
  sendData(res, await fullInvoice(pool, a, id));
});

export const paymentSchema = z.object({
  amountMinor: z.number().int().positive('Amount must be greater than zero.').max(100_000_000),
  method: z.enum(['cash_simulated', 'card_simulated', 'insurance_simulated']),
  reference: z.string().trim().max(60).optional(),
});

/** Payments require an Idempotency-Key: a retried request must never record the same payment twice. */
billingRoutes.post(
  '/invoices/:id/payments',
  requirePermission('billing:manage'),
  (req, _res, next) =>
    next(
      req.header('idempotency-key')
        ? undefined
        : new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Send an Idempotency-Key header with payments.'),
    ),
  validate({ params: idParams, body: paymentSchema }),
  idempotent,
  async (req, res) => {
    const a = actor(req);
    const id = (req.valid.params as { id: string }).id;
    const b = req.valid.body as z.infer<typeof paymentSchema>;
    await withTransaction(async (db) => {
      const inv = await loadInvoice(db, a, id, true);
      if (inv.status !== 'issued')
        throw new AppError(409, 'INVALID_TRANSITION', `Payments can only be recorded on issued invoices (this one is ${inv.status}).`);
      const outstanding = Number(inv.total_minor) - Number(inv.paid_minor);
      if (b.amountMinor > outstanding)
        throw new AppError(422, 'OVERPAYMENT', `The amount is more than the ${toAmount(outstanding)} outstanding.`, {
          outstanding: toAmount(outstanding),
        });
      await db.query(
        'INSERT INTO invoice_payments (invoice_id, amount_minor, method, reference, received_by) VALUES ($1, $2, $3, $4, $5)',
        [id, b.amountMinor, b.method, b.reference ?? null, a.actorId],
      );
      const paid = Number(inv.paid_minor) + b.amountMinor;
      await db.query(
        `UPDATE invoices SET paid_minor = $2, status = CASE WHEN $2 = total_minor THEN 'paid' ELSE status END, version = version + 1, updated_at = now() WHERE id = $1`,
        [id, paid],
      );
      await recordAudit(db, a, {
        action: 'invoice.payment_recorded',
        entityType: 'invoice',
        entityId: id,
        patientId: inv.patient_id,
        after: { amountMinor: b.amountMinor, method: b.method },
      });
    });
    sendData(res, await fullInvoice(pool, a, id), 201);
  },
);

billingRoutes.post(
  '/invoices/:id/void',
  requirePermission('billing:manage'),
  requireRecentReauth,
  validate({ params: idParams, body: z.object({ reason }) }),
  async (req, res) => {
    const a = actor(req);
    const id = (req.valid.params as { id: string }).id;
    await withTransaction(async (db) => {
      const inv = await loadInvoice(db, a, id, true);
      assertTransition(INVOICE, 'invoice', inv.status, 'void');
      if (Number(inv.paid_minor) > 0)
        throw new AppError(422, 'INVOICE_HAS_PAYMENTS', 'An invoice with recorded payments cannot be voided.');
      await db.query(`UPDATE invoices SET status = 'void', void_reason = $2, version = version + 1, updated_at = now() WHERE id = $1`, [
        id,
        (req.valid.body as { reason: string }).reason,
      ]);
      await recordAudit(db, a, {
        action: 'invoice.voided',
        entityType: 'invoice',
        entityId: id,
        patientId: inv.patient_id,
        after: req.valid.body,
      });
    });
    sendData(res, await fullInvoice(pool, a, id));
  },
);
