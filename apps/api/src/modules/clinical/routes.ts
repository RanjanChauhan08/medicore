import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { actor } from '../../lib/context.js';
import { forbidden } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { idParams, reason } from '../../lib/validation.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { encounterService } from './encounters.js';
import { labService } from './labs.js';
import { prescriptionService } from './prescriptions.js';

const roles =
  (...allowed: string[]): RequestHandler =>
  (req, _res, next) =>
    next(allowed.includes(req.auth!.role) ? undefined : forbidden());
const id = (req: { valid: { params?: unknown } }) => (req.valid.params as { id: string }).id;

export const vitalsSchema = z
  .object({
    systolic: z.number().int().min(50).max(260),
    diastolic: z.number().int().min(30).max(160),
    heartRate: z.number().int().min(20).max(250),
    respiratoryRate: z.number().int().min(4).max(60),
    temperatureC: z.number().min(30).max(45),
    spo2: z.number().int().min(50).max(100),
    weightKg: z.number().min(0.5).max(400),
    heightCm: z.number().min(30).max(250),
  })
  .partial()
  .strict()
  .refine((v) => v.systolic === undefined || v.diastolic === undefined || v.diastolic < v.systolic, {
    message: 'Diastolic pressure must be lower than systolic.',
    path: ['diastolic'],
  });

export const prescriptionSchema = z.object({
  medicationCode: z.string().regex(/^[A-Z0-9-]{3,20}$/, 'Choose a medicine from the formulary.'),
  dose: z.number().positive('Dose must be greater than zero.').max(100_000),
  unit: z.enum(['mg', 'mcg', 'g', 'ml', 'units']),
  route: z.enum(['oral', 'iv', 'im', 'sc', 'topical', 'inhaled']),
  frequencyPerDay: z.number().int().min(1).max(6),
  durationDays: z.number().int().min(1).max(90),
  instructions: z.string().trim().max(300).optional(),
  allergyOverrideReason: z.string().trim().min(10).max(200).optional(),
});

export const clinicalRoutes = Router();

// ---- encounters
clinicalRoutes.post(
  '/appointments/:id/encounter',
  requirePermission('encounters:manage'),
  validate({ params: idParams, body: z.object({ chiefComplaint: z.string().trim().max(300).optional() }) }),
  async (req, res) =>
    sendData(res, await encounterService.start(actor(req), id(req), (req.valid.body as { chiefComplaint?: string }).chiefComplaint), 201),
);
clinicalRoutes.get('/encounters/:id', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await encounterService.get(actor(req), id(req))),
);
clinicalRoutes.patch(
  '/encounters/:id',
  requirePermission('vitals:record'),
  validate({
    params: idParams,
    body: z
      .object({
        chiefComplaint: z.string().trim().max(300).optional(),
        clinicalNotes: z.string().trim().max(5000).optional(),
        vitals: vitalsSchema.optional(),
      })
      .strict(),
  }),
  async (req, res) => sendData(res, await encounterService.update(actor(req), id(req), req.valid.body as never, req.header('if-match'))),
);
clinicalRoutes.post('/encounters/:id/finish', requirePermission('encounters:manage'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await encounterService.finish(actor(req), id(req))),
);
clinicalRoutes.post(
  '/encounters/:id/diagnoses',
  requirePermission('diagnoses:write'),
  validate({
    params: idParams,
    body: z.object({
      code: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/, 'Use an ICD-10 style code, e.g. J06.9.'),
      description: z.string().trim().min(2).max(200),
      kind: z.enum(['provisional', 'confirmed', 'ruled_out']).default('confirmed'),
    }),
  }),
  async (req, res) => sendData(res, await encounterService.addDiagnosis(actor(req), id(req), req.valid.body as never), 201),
);
clinicalRoutes.get('/patients/:id/encounters', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await encounterService.listForPatient(actor(req), id(req))),
);

// ---- prescriptions
clinicalRoutes.get('/medications', roles('doctor', 'nurse'), async (_req, res) => sendData(res, await prescriptionService.formulary()));
clinicalRoutes.post(
  '/encounters/:id/prescriptions',
  requirePermission('prescriptions:write'),
  validate({ params: idParams, body: prescriptionSchema }),
  async (req, res) => sendData(res, await prescriptionService.create(actor(req), id(req), req.valid.body as never), 201),
);
clinicalRoutes.post('/prescriptions/:id/sign', requirePermission('prescriptions:write'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await prescriptionService.transition(actor(req), id(req), 'active')),
);
clinicalRoutes.post(
  '/prescriptions/:id/complete',
  requirePermission('prescriptions:write'),
  validate({ params: idParams }),
  async (req, res) => sendData(res, await prescriptionService.transition(actor(req), id(req), 'completed')),
);
clinicalRoutes.post(
  '/prescriptions/:id/cancel',
  requirePermission('prescriptions:write'),
  validate({ params: idParams, body: z.object({ reason }) }),
  async (req, res) =>
    sendData(res, await prescriptionService.transition(actor(req), id(req), 'cancelled', (req.valid.body as { reason: string }).reason)),
);
clinicalRoutes.get('/patients/:id/prescriptions', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await prescriptionService.listForPatient(actor(req), id(req))),
);

// ---- labs
clinicalRoutes.get('/lab-tests', async (_req, res) => sendData(res, await labService.catalogue()));
clinicalRoutes.post(
  '/encounters/:id/lab-orders',
  requirePermission('labs:order'),
  validate({
    params: idParams,
    body: z.object({
      testCode: z.string().regex(/^[A-Z0-9]{1,12}$/, 'Choose a test.'),
      priority: z.enum(['routine', 'urgent', 'stat']).default('routine'),
      clinicalNote: z.string().trim().max(300).optional(),
    }),
  }),
  async (req, res) => sendData(res, await labService.order(actor(req), id(req), req.valid.body as never), 201),
);
clinicalRoutes.get(
  '/lab-orders',
  roles('lab_technician', 'nurse', 'doctor'),
  validate({
    query: z.object({
      status: z
        .string()
        .regex(/^[a-z_,]+$/)
        .optional(),
      limit: z.coerce.number().int().min(1).max(200).default(100),
    }),
  }),
  async (req, res) => sendData(res, await labService.worklist(actor(req), req.valid.query as never)),
);
clinicalRoutes.get(
  '/lab-orders/:id',
  roles('lab_technician', 'nurse', 'doctor', 'patient'),
  validate({ params: idParams }),
  async (req, res) => sendData(res, await labService.get(actor(req), id(req))),
);
const accession = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^ACC\d{6,}$/, 'Scan or type the accession number (ACC…).');
clinicalRoutes.post(
  '/lab-orders/:id/collect',
  requirePermission('labs:collect'),
  validate({ params: idParams, body: z.object({ accessionNumber: accession }) }),
  async (req, res) =>
    sendData(res, await labService.collect(actor(req), id(req), (req.valid.body as { accessionNumber: string }).accessionNumber)),
);
clinicalRoutes.post('/lab-orders/:id/start', requirePermission('labs:process'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await labService.start(actor(req), id(req))),
);
clinicalRoutes.post(
  '/lab-orders/:id/result',
  requirePermission('labs:process'),
  validate({
    params: idParams,
    body: z.object({
      accessionNumber: accession,
      patientMrn: z
        .string()
        .trim()
        .toUpperCase()
        .regex(/^MRN\d{6,}$/, 'Enter the MRN printed on the label.'),
      value: z.number({ required_error: 'A result value is required.', invalid_type_error: 'The result must be a number.' }),
      unit: z.string().trim().min(1).max(20),
    }),
  }),
  async (req, res) => sendData(res, await labService.result(actor(req), id(req), req.valid.body as never), 201),
);
clinicalRoutes.post(
  '/lab-orders/:id/amend',
  requirePermission('labs:process'),
  validate({
    params: idParams,
    body: z.object({ value: z.number(), unit: z.string().trim().min(1).max(20), reason: z.string().trim().min(10).max(300) }),
  }),
  async (req, res) => sendData(res, await labService.amend(actor(req), id(req), req.valid.body as never), 201),
);
clinicalRoutes.post('/lab-orders/:id/verify', requirePermission('labs:verify'), validate({ params: idParams }), async (req, res) =>
  sendData(res, await labService.verify(actor(req), id(req))),
);
clinicalRoutes.post(
  '/lab-orders/:id/cancel',
  roles('doctor', 'lab_technician'),
  validate({ params: idParams, body: z.object({ reason }) }),
  async (req, res) => sendData(res, await labService.cancel(actor(req), id(req), (req.valid.body as { reason: string }).reason)),
);
clinicalRoutes.get(
  '/patients/:id/lab-results',
  roles('patient', 'doctor', 'nurse', 'lab_technician'),
  validate({ params: idParams }),
  async (req, res) => sendData(res, await labService.resultsForPatient(actor(req), id(req))),
);
