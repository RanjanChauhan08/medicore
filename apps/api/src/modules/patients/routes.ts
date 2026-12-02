import { Router } from 'express';
import { z } from 'zod';
import { CONSENT_TYPES } from '../../lib/consent.js';
import { actor } from '../../lib/context.js';
import { sendData, sendPage } from '../../lib/http.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { idParams, isoDate, phone, timezone, uuid } from '../../lib/validation.js';
import { idempotent } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { patientService } from './service.js';

const name = z
  .string()
  .trim()
  .min(1, 'Required.')
  .max(60)
  .regex(/^[\p{L}' .-]+$/u, 'Use letters, spaces, apostrophes or hyphens.');
const demographics = {
  givenName: name,
  familyName: name,
  dateOfBirth: isoDate.refine((d) => d > '1900-01-01', 'Enter a realistic date of birth.'),
  sex: z.enum(['female', 'male', 'other', 'unknown']),
  phone: phone.optional(),
  email: z.string().trim().toLowerCase().email('Enter a valid email address.').max(254).optional(),
  addressLine: z.string().trim().max(200).optional(),
  city: z.string().trim().max(80).optional(),
  postalCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9 -]{3,10}$/, 'Invalid postal code.')
    .optional(),
  preferredLanguage: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
  timezone: timezone.optional(),
};
export const registerSchema = z
  .object({
    ...demographics,
    consents: z
      .object(Object.fromEntries(CONSENT_TYPES.map((t) => [t, z.boolean().optional()])))
      .partial()
      .optional(),
    confirmNotDuplicate: z.boolean().optional(),
  })
  .strict();
export const updatePatientSchema = z.object(demographics).partial().strict();

export const patientRoutes = Router();

patientRoutes.post('/', requirePermission('patients:register'), validate({ body: registerSchema }), idempotent, async (req, res) => {
  sendData(res, await patientService.register(actor(req), req.valid.body as z.infer<typeof registerSchema>), 201);
});

patientRoutes.get(
  '/',
  requirePermission('patients:read_demographics'),
  validate({ query: pageQuerySchema.extend({ q: z.string().trim().min(1).max(80).optional() }) }),
  async (req, res) => {
    const page = await patientService.search(actor(req), req.valid.query as { q?: string; limit: number; cursor?: string });
    sendPage(res, page.items, page.nextCursor);
  },
);

patientRoutes.get('/:id', requirePermission('patients:read_demographics'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await patientService.get(actor(req), (req.valid.params as { id: string }).id));
});

patientRoutes.patch(
  '/:id',
  requirePermission('patients:update_demographics'),
  validate({ params: idParams, body: updatePatientSchema }),
  async (req, res) => {
    const p = await patientService.update(
      actor(req),
      (req.valid.params as { id: string }).id,
      req.valid.body as object,
      req.header('if-match'),
    );
    res.setHeader('ETag', `"${(p as { version?: number }).version}"`);
    sendData(res, p);
  },
);

patientRoutes.get('/:id/summary', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await patientService.summary(actor(req), (req.valid.params as { id: string }).id));
});

patientRoutes.post(
  '/:id/allergies',
  requirePermission('allergies:write'),
  validate({
    params: idParams,
    body: z.object({
      substance: z.string().trim().min(2).max(80),
      reaction: z.string().trim().max(200).optional(),
      severity: z.enum(['mild', 'moderate', 'severe']),
    }),
  }),
  async (req, res) => {
    sendData(res, await patientService.addAllergy(actor(req), (req.valid.params as { id: string }).id, req.valid.body as never), 201);
  },
);

patientRoutes.post(
  '/:id/care-team',
  requirePermission('careteam:assign'),
  validate({ params: idParams, body: z.object({ userId: uuid, relationship: z.enum(['nurse', 'consulting']) }) }),
  async (req, res) => {
    sendData(
      res,
      await patientService.addCareTeamMember(actor(req), (req.valid.params as { id: string }).id, req.valid.body as never),
      201,
    );
  },
);

patientRoutes.delete(
  '/:id/care-team/:memberId',
  requirePermission('careteam:assign'),
  validate({ params: z.object({ id: uuid, memberId: uuid }) }),
  async (req, res) => {
    const p = req.valid.params as { id: string; memberId: string };
    sendData(res, await patientService.endCareTeamMember(actor(req), p.id, p.memberId));
  },
);

patientRoutes.post(
  '/:id/break-glass',
  requirePermission('break_glass'),
  validate({
    params: idParams,
    body: z.object({ reason: z.string().trim().min(20, 'Explain the emergency (at least 20 characters).').max(300) }),
  }),
  async (req, res) => {
    sendData(
      res,
      await patientService.breakGlass(actor(req), (req.valid.params as { id: string }).id, (req.valid.body as { reason: string }).reason),
      201,
    );
  },
);

patientRoutes.get(
  '/:id/access-log',
  requirePermission('access_log:read'),
  validate({ params: idParams, query: pageQuerySchema }),
  async (req, res) => {
    const page = await patientService.accessLog(actor(req), (req.valid.params as { id: string }).id, req.valid.query as { limit: number });
    sendPage(res, page.items, page.nextCursor);
  },
);

patientRoutes.get('/:id/consents', requirePermission('consents:read'), validate({ params: idParams }), async (req, res) => {
  sendData(res, await patientService.consents(actor(req), (req.valid.params as { id: string }).id));
});

patientRoutes.put(
  '/:id/consents/:type',
  requirePermission('consents:record'),
  validate({
    params: z.object({ id: uuid, type: z.enum(CONSENT_TYPES) }),
    body: z.object({
      status: z.enum(['granted', 'revoked']),
      method: z.enum(['portal', 'in_person', 'paper']).optional(),
      note: z.string().trim().max(300).optional(),
    }),
  }),
  async (req, res) => {
    const p = req.valid.params as { id: string; type: (typeof CONSENT_TYPES)[number] };
    sendData(res, await patientService.changeConsent(actor(req), p.id, p.type, req.valid.body as never));
  },
);
