import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { ENGINE_PORT, FHIR_PORT, TEST_ENV } from './env.js';

/**
 * 1. Rebuilds the test database from the migrations and loads the synthetic seed.
 * 2. Starts the real Python analytics service and the local FHIR mock server (integration, not mocks
 *    inside the API). PYTHON points at an interpreter with both services' requirements installed.
 */
export default async function globalSetup() {
  Object.assign(process.env, TEST_ENV);
  const { pool } = await import('../src/db/pool.js');
  const { migrate } = await import('../src/db/migrate.js');
  const { seed } = await import('../src/db/seed.js');
  const client = await pool.connect();
  try {
    await client.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await migrate(client);
  } finally {
    client.release();
  }
  await seed();
  await pool.end();

  const children: ChildProcess[] = [];
  const healthy = (port: number) =>
    fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.ok,
      () => false,
    );
  const start = async (dir: string, port: number) => {
    if (await healthy(port)) return;
    children.push(
      spawn(process.env.PYTHON ?? 'python3', ['-m', 'uvicorn', 'app.main:app', '--port', String(port), '--log-level', 'warning'], {
        cwd: path.resolve(import.meta.dirname, `../../../services/${dir}`),
        env: { ...process.env, SERVICE_TOKEN_SECRET: TEST_ENV.SERVICE_TOKEN_SECRET, LOG_LEVEL: 'WARNING' },
        stdio: 'inherit',
      }),
    );
    for (let i = 0; i < 60 && !(await healthy(port)); i++) await new Promise((r) => setTimeout(r, 200));
    if (!(await healthy(port))) throw new Error(`${dir} did not start; set PYTHON to an interpreter with its requirements installed`);
  };
  await Promise.all([start('analytics', ENGINE_PORT), start('fhir-mock', FHIR_PORT)]);
  return () => children.forEach((c) => c.kill('SIGTERM'));
}
