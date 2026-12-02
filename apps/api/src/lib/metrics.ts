import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry });

export const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request duration in seconds',
  labelNames: ['method', 'route', 'status'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

export const jobsProcessed = new client.Counter({
  name: 'jobs_processed_total',
  help: 'Background jobs processed, by queue and outcome',
  labelNames: ['queue', 'outcome'] as const,
  registers: [registry],
});

export const recordAccess = new client.Counter({
  name: 'medicore_record_access_total',
  help: 'Patient record access decisions by outcome and basis (denied spikes are an incident signal)',
  labelNames: ['outcome', 'basis'] as const,
  registers: [registry],
});

export const appointmentOutcomes = new client.Counter({
  name: 'medicore_appointment_bookings_total',
  help: 'Booking attempts by outcome (booked, conflict, rejected)',
  labelNames: ['outcome'] as const,
  registers: [registry],
});

export const fhirExchanges = new client.Counter({
  name: 'medicore_fhir_exchanges_total',
  help: 'FHIR exchanges by direction and outcome',
  labelNames: ['direction', 'outcome'] as const,
  registers: [registry],
});

export const notificationLag = new client.Histogram({
  name: 'medicore_notification_delivery_seconds',
  help: 'Seconds from a notification being queued to being sent',
  buckets: [1, 5, 15, 60, 300, 900, 3600],
  registers: [registry],
});
