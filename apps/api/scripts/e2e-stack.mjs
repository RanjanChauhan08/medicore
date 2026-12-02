/**
 * Starts a fresh stack for end-to-end tests (Windows, macOS, Linux): resets the database to the demo
 * seed, then runs the API, the worker, the Python analytics service and the local FHIR mock.
 * PYTHON may point at a virtualenv interpreter that has both services' requirements installed.
 */
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const node = (file) => spawn(process.execPath, [path.join(root, 'dist', file)], { cwd: root, stdio: 'inherit', env: process.env });

const reset = spawnSync(process.execPath, [path.join(root, 'dist', 'db', 'reset-cli.js')], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});
if (reset.status !== 0) process.exit(reset.status ?? 1);

const python = (dir, url, fallback) =>
  spawn(
    process.env.PYTHON ?? 'python3',
    ['-m', 'uvicorn', 'app.main:app', '--port', new URL(url ?? fallback).port, '--log-level', 'warning'],
    {
      cwd: path.join(root, '..', '..', 'services', dir),
      stdio: 'inherit',
      env: { ...process.env, LOG_LEVEL: 'WARNING' },
    },
  );

const children = [
  python('analytics', process.env.ANALYTICS_URL, 'http://127.0.0.1:8200'),
  python('fhir-mock', process.env.FHIR_BASE_URL, 'http://127.0.0.1:8290/fhir'),
  node('worker.js'),
  node('server.js'),
];
const stop = () => children.forEach((c) => c.kill('SIGTERM'));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const c of children)
  c.on('exit', (code) => {
    if (code) {
      stop();
      process.exit(code);
    }
  });
