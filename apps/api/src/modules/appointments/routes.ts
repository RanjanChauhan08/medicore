import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { actor } from '../../lib/context.js';
import { forbidden } from '../../lib/errors.js';
import { sendData, sendPage } from '../../lib/http.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { idParams, instant, isoDate, reason, uuid } from '../../lib/validation.js';
import { requirePermission } from '../../middleware/auth.js';
import { idempotent } from '../../middleware/idempotency.js';
import { validate } from '../../middleware/validate.js';
import { appointmentService } from './service.js';

const roles =
  (...allowed: string[]): RequestHandler =>
  (req, _res, next) =>
    next(allowed.includes(req.auth!.role) ? undefined : forbidden());

export const bookSchema = z.object({
  patientId: uuid,
  providerId: uuid,
  startsAt: instant,
  endsAt: instant.optional(),
  type: z.enum(['consultation', 'follow_up', 'procedure', 'telehealth']).optional(),
  reason: z.string().trim().max(200).optional(),
});

export const appointmentRoutes = Router();

appointmentRoutes.get(
  '/',
  roles('patient', 'receptionist', 'doctor', 'nurse'),
  validate({
    query: pageQuerySchema.extend({
      from: instant.optional(),
      to: instant.optional(),
      status: z
        .string()
        .regex(/^[a-z_,]+$/)
        .optional(),
      providerId: uuid.optional(),
      patientId: uuid.optional(),
      order: z.enum(['asc', 'desc']).default('asc'),
    }),
  }),
  async (req, res) => {
    const page = await appointmentService.list(actor(req), req.valid.query as never);
    sendPage(res, page.items, page.nextCursor);
  },
);

/** Idempotency-Key makes a retried booking (network blip, double click) return the first result. */
appointmentRoutes.post('/', requirePermission('appointments:book'), validate({ body: bookSchema }), idempotent, async (req, res) => {
  sendData(res, await appointmentService.book(actor(req), req.valid.body as z.infer<typeof bookSchema>), 201);
});

appointmentRoutes.get('/:id', roles('patient', 'receptionist', 'doctor', 'nurse'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await appointmentService.get(actor(req), (req.valid.params as { id: string }).id));
});

appointmentRoutes.get(
  '/:id/history',
  roles('patient', 'receptionist', 'doctor', 'nurse'),
  validate({ params: idParams }),
  async (req, res) => {
    sendData(res, await appointmentService.history(actor(req), (req.valid.params as { id: string }).id));
  },
);

appointmentRoutes.post(
  '/:id/cancel',
  requirePermission('appointments:cancel'),
  validate({ params: idParams, body: z.object({ reason }) }),
  async (req, res) => {
    sendData(
      res,
      await appointmentService.cancel(actor(req), (req.valid.params as { id: string }).id, (req.valid.body as { reason: string }).reason),
    );
  },
);

appointmentRoutes.post(
  '/:id/reschedule',
  requirePermission('appointments:book'),
  validate({ params: idParams, body: z.object({ startsAt: instant, endsAt: instant.optional(), providerId: uuid.optional() }) }),
  idempotent,
  async (req, res) => {
    sendData(res, await appointmentService.reschedule(actor(req), (req.valid.params as { id: string }).id, req.valid.body as never), 201);
  },
);

appointmentRoutes.post('/:id/check-in', requirePermission('appointments:checkin'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await appointmentService.checkIn(actor(req), (req.valid.params as { id: string }).id));
});

appointmentRoutes.post('/:id/no-show', roles('receptionist', 'doctor', 'nurse'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await appointmentService.noShow(actor(req), (req.valid.params as { id: string }).id));
});

export const waitlistRoutes = Router();
waitlistRoutes.use(roles('patient', 'receptionist'));

waitlistRoutes.get(
  '/',
  validate({ query: z.object({ status: z.enum(['waiting', 'offered', 'booked', 'expired', 'cancelled']).optional() }) }),
  async (req, res) => {
    sendData(res, await appointmentService.listWaitlist(actor(req), (req.valid.query as { status?: string }).status));
  },
);

waitlistRoutes.post(
  '/',
  validate({
    body: z.object({
      patientId: uuid,
      departmentId: uuid,
      providerId: uuid.optional(),
      earliestDate: isoDate,
      latestDate: isoDate,
      note: z.string().trim().max(200).optional(),
    }),
  }),
  async (req, res) => {
    sendData(res, await appointmentService.joinWaitlist(actor(req), req.valid.body as never), 201);
  },
);

waitlistRoutes.post('/:id/accept', validate({ params: idParams }), async (req, res) => {
  sendData(res, await appointmentService.acceptOffer(actor(req), (req.valid.params as { id: string }).id), 201);
});

waitlistRoutes.post('/:id/cancel', validate({ params: idParams }), async (req, res) => {
  sendData(res, await appointmentService.leaveWaitlist(actor(req), (req.valid.params as { id: string }).id));
});
