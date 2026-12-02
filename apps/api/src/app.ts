import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { logger } from './lib/logger.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/error-handler.js';
import { requestContext } from './middleware/request-context.js';
import { adminRoutes } from './modules/admin/routes.js';
import { appointmentRoutes, waitlistRoutes } from './modules/appointments/routes.js';
import { authRoutes } from './modules/auth/routes.js';
import { billingRoutes } from './modules/billing/routes.js';
import { clinicalRoutes } from './modules/clinical/routes.js';
import { directoryRoutes } from './modules/directory/routes.js';
import { fhirRoutes } from './modules/fhir/routes.js';
import { docsRoutes } from './modules/health/docs.js';
import { healthRoutes } from './modules/health/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { patientRoutes } from './modules/patients/routes.js';
import { reportRoutes } from './modules/reports/routes.js';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1); // one reverse proxy (nginx / the host's load balancer) in front
  app.use(requestContext);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId,
      autoLogging: { ignore: (req) => req.url === '/health' || req.url === '/metrics' },
      // Never log query strings (they can carry search terms such as names) or request bodies.
      serializers: { req: (req) => ({ id: req.id, method: req.method, url: String(req.url).split('?')[0] }) },
    }),
  );
  app.use(helmet());
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store'); // clinical data must not sit in shared caches
    next();
  });
  app.use(healthRoutes);
  app.use(docsRoutes);

  const v1 = express.Router();
  v1.use(express.json({ limit: '100kb', type: ['application/json', 'application/fhir+json'] }));
  v1.use('/auth', authRoutes);
  v1.use('/me', authenticate, meRoutes);
  v1.use('/patients', authenticate, patientRoutes);
  v1.use('/appointments', authenticate, appointmentRoutes);
  v1.use('/waitlist', authenticate, waitlistRoutes);
  v1.use('/fhir', authenticate, fhirRoutes);
  v1.use('/reports', authenticate, reportRoutes);
  v1.use('/admin', authenticate, adminRoutes);
  v1.use(authenticate, directoryRoutes);
  v1.use(authenticate, clinicalRoutes);
  v1.use(authenticate, billingRoutes);

  app.use('/api/v1', v1);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
