// Test configuration. Separate database and Redis DB, so tests never touch development data.
export const ENGINE_PORT = Number(process.env.TEST_ENGINE_PORT ?? 18_100);
export const FHIR_PORT = Number(process.env.TEST_FHIR_PORT ?? 18_190);
export const TEST_ENV = {
  NODE_ENV: 'test',
  APP_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/medicore_test',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6379/14',
  JWT_ACCESS_SECRET: 'test-access-secret-that-is-at-least-32-characters',
  SERVICE_TOKEN_SECRET: 'test-service-secret-that-is-at-least-32-characters',
  ANALYTICS_URL: `http://127.0.0.1:${ENGINE_PORT}`,
  FHIR_BASE_URL: `http://127.0.0.1:${FHIR_PORT}/fhir`,
  FHIR_TIMEOUT_MS: '2000',
  LOG_LEVEL: 'silent',
  MFA_DEV_ECHO: 'true',
  LOGIN_RATE_LIMIT: '1000',
};
