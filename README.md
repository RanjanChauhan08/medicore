# MediCore — hospital and patient-care platform (Project 03)

Role-based hospital system: patient registration, provider schedules, appointments with **no overlapping doctor
bookings**, encounters, diagnoses, prescriptions with server-side safety checks, lab orders and results with
wrong-patient protection, simulated billing, consent management, append-only audit and **record-access logs**,
FHIR R4 exchange, and operational analytics.

> **Synthetic data only.** This is an educational engineering assessment, not a medical device and not a
> certification of any legal or regulatory compliance. It never diagnoses or recommends treatment. Billing and
> payments are simulated; email/SMS go to sandboxes. The database refuses any patient row not flagged synthetic.

| | |
| --- | --- |
| Stack | Next.js 15 + React 19 + Tailwind + TanStack Query · Express 5 + TypeScript + PostgreSQL 16 (raw SQL) · Redis + BullMQ · FastAPI (Python 3.13) · local FHIR R4 mock · Docker Compose · GitHub Actions |
| Roles | patient, receptionist, doctor, nurse, lab technician, billing officer, hospital administrator |
| Tests | 110 API (Vitest + Supertest, real PostgreSQL, real Python services; 90 % line coverage), 38 web (RTL, route handlers, middleware), 26 pytest, 11 Playwright end-to-end — see `evidence/test-runs/` |
| API | 93 operations, OpenAPI generated from the code (`apps/api/openapi.yaml`), Swagger UI at `/api/docs`, Postman collection in `docs/api/` |

![Architecture](docs/diagrams/architecture.png)

## Repository layout

```
apps/api            Express API + worker (TypeScript). src/modules/<area>/{routes,service}.ts, src/lib (access, consent, schedule, state…)
apps/web            Next.js app: one area per role, BFF proxy, httpOnly-cookie sessions
services/analytics  FastAPI reports + clinical data processing pipeline (CLI + API) + benchmark
services/fhir-mock  Local FHIR R4 server (synthetic data, fault injection)
infra               nginx (TLS), encrypted backup / restore / restore drill
docs                architecture, database, API, security, testing, git, CI/CD, deployment, operations, ADRs, per-assessment notes
evidence            test runs, screenshots, drills, capstone result
```

## Prerequisites

Docker Desktop (or Docker Engine + Compose v2) — that is all for the containerised run.
For local development without Docker: Node.js 22, Python 3.13, PostgreSQL 16, Redis 7.

## Run everything with Docker (recommended)

```bash
cp .env.example .env            # then replace the three placeholder secrets
docker compose up --build -d    # migrate + seed run automatically before the API starts
```

Windows: `scripts\windows\start-local.cmd` does the same. Open:

| | URL |
| --- | --- |
| App | http://localhost:3200 |
| API + Swagger UI | http://localhost:4200/api/docs |
| Email sandbox (Mailpit) | http://localhost:8225 |
| FHIR mock | http://localhost:8290/fhir/metadata |

Demo accounts (all synthetic, password `Password123!`; staff get a one-time code shown on screen in demo mode):

| Email | Role |
| --- | --- |
| asha.patient@medicore.test / ravi.patient@medicore.test / meera.patient@medicore.test | Patients |
| reception@medicore.test | Receptionist |
| dr.mehta@medicore.test (General Medicine) · dr.rao@medicore.test (Cardiology) · dr.evans@medicore.test (Telehealth, Europe/London) | Doctors |
| nurse.thomas@medicore.test · nurse.das@medicore.test | Nurses |
| lab@medicore.test | Lab technician |
| billing@medicore.test | Billing officer |
| admin@medicore.test | Hospital administrator |

## Local development (without Docker for the apps)

```bash
docker compose up -d db redis mailpit fhir-mock analytics      # or run your own Postgres/Redis
cd apps/api && cp .env.example .env && npm ci
npm run migrate && npm run seed                                # migrations (checksummed, advisory-locked) + synthetic seed
npm run dev            # API on :4000      (npm run dev:worker in a second terminal)
cd ../web && cp .env.example .env && npm ci && npm run dev     # web on :3000
cd ../../services/analytics && python -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt
uvicorn app.main:app --port 8000
```

`npm run db:reset` (API) rebuilds the database from scratch with the seed (refuses in production).

## Tests

```bash
# API: needs PostgreSQL (TEST_DATABASE_URL, default postgres://postgres@localhost:5432/medicore_test) and Redis.
# Starts the real analytics service and FHIR mock with PYTHON (an interpreter with both requirements installed).
cd apps/api && PYTHON=python3 npm test            # npm run test:coverage for coverage
cd apps/web && npm test                           # component, route-handler and middleware tests
cd apps/web && npm run test:e2e                   # Playwright, full stack (PW_CHANNEL=chrome to use installed Chrome)
cd services/analytics && pytest && python bench.py
cd services/fhir-mock && pytest
cd apps/api && npm run capstone                   # capstone demonstration against a seeded database
cd apps/api && npm run incident-drill             # five incident simulations with evidence output
```

## Deployment

`docker-compose.prod.yml` (TLS nginx, Docker secrets, internal data network, encrypted backups) or the Render
blueprint `render.yaml`. See [docs/deployment.md](docs/deployment.md). Releases: tag `vX.Y.Z` → signed images →
staging; production via the approval-gated `deploy.yml` ([docs/ci-cd.md](docs/ci-cd.md)).

## Documentation

- [Assessment map](docs/assessments.md) — where each of the 15 assessments, the capstone and the NFRs are implemented, tested and evidenced
- [Architecture](docs/architecture.md) · [Database](docs/database.md) · [API](docs/api.md) · [Security & privacy](docs/security.md)
- [Scheduling & workflow engine](docs/workflow-engine.md) · [Interoperability (FHIR)](docs/interoperability.md) · [Analytics & data processing](docs/analytics.md)
- [Testing](docs/testing.md) · [Git & clinical change review](docs/git-workflow.md) · [CI/CD](docs/ci-cd.md) · [Deployment](docs/deployment.md)
- [Runbook](docs/operations/runbook.md) · [Incident response & contacts](docs/operations/incident-response.md) · [Post-mortems](docs/operations/postmortems/)
- [Known limitations](docs/limitations.md) · [Demo script](docs/demo-script.md) · [ADRs](docs/adr/)
