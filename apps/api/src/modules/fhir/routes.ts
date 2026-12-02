import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../config/env.js';
import { pool } from '../../db/pool.js';
import { requirePatientAccess } from '../../lib/access.js';
import { actor } from '../../lib/context.js';
import { notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { idParams, uuid } from '../../lib/validation.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { toFhirPatient } from './mapper.js';
import { everything, listExchanges, requestExport, requestImport } from './service.js';

export const fhirRoutes = Router();

/** FHIR responses use the FHIR media type and are returned as-is (not wrapped in { data }). */
const fhir = (res: import('express').Response, body: unknown, status = 200) =>
  res.status(status).type('application/fhir+json').send(JSON.stringify(body));

fhirRoutes.get('/metadata', (_req, res) =>
  fhir(res, {
    resourceType: 'CapabilityStatement',
    status: 'active',
    kind: 'instance',
    fhirVersion: '4.0.1',
    format: ['json'],
    rest: [{ mode: 'server', resource: [{ type: 'Patient', interaction: [{ code: 'read' }], operation: [{ name: 'everything' }] }] }],
    implementation: { description: 'MediCore synthetic-data FHIR facade (read-only)' },
  }),
);

fhirRoutes.get('/Patient/:id', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) => {
  const id = (req.valid.params as { id: string }).id;
  await requirePatientAccess(actor(req), id, 'clinical', 'fhir.patient');
  const { rows } = await pool.query('SELECT * FROM patients WHERE id = $1', [id]);
  if (!rows[0]) throw notFound('Patient');
  fhir(res, { ...toFhirPatient(rows[0]), id });
});

fhirRoutes.get('/Patient/:id/$everything', requirePermission('clinical:read'), validate({ params: idParams }), async (req, res) => {
  fhir(res, await everything(actor(req), (req.valid.params as { id: string }).id));
});

fhirRoutes.post(
  '/exports',
  requirePermission('fhir:export'),
  validate({ body: z.object({ patientId: uuid, force: z.boolean().default(false) }) }),
  async (req, res) => {
    const b = req.valid.body as { patientId: string; force: boolean };
    sendData(res, await requestExport(actor(req), b.patientId, b.force), 202);
  },
);

fhirRoutes.post(
  '/imports',
  requirePermission('fhir:import'),
  validate({
    body: z.object({ remotePatientId: z.string().regex(/^[A-Za-z0-9\-.]{1,64}$/, 'A FHIR resource id (letters, digits, - and .).') }),
  }),
  async (req, res) => {
    sendData(res, await requestImport(actor(req), (req.valid.body as { remotePatientId: string }).remotePatientId), 202);
  },
);

fhirRoutes.get('/exchanges', requirePermission('fhir:status'), async (req, res) => {
  sendData(res, { server: env.FHIR_BASE_URL, exchanges: await listExchanges(actor(req)) });
});
