# MediCore API (Assessments 02, 03, 04, 07, 08, 12, 13)

Express 5 + TypeScript + PostgreSQL (raw SQL through `pg`, no ORM) + BullMQ.

```
src/
  config/env.ts            validated configuration (fails fast; NAME_FILE secrets; shared-server DB support)
  db/migrations/*.sql      schema (checksummed, advisory-locked runner); seed.ts = synthetic data
  lib/access.ts            record-level authorization + access logging (the core privacy control)
  lib/permissions.ts       role → permission map (least privilege)
  lib/consent.ts           consent checks used inside workflows
  lib/schedule.ts          provider availability in local time zones (DST-aware)
  lib/state.ts             explicit state machines + optimistic concurrency
  modules/
    auth, me               sessions, MFA (simulated SMS), refresh rotation, re-authentication
    patients               registration, search, demographics, allergies, care team, break-glass, consents, access log
    directory              departments, providers, weekly hours, blocked time, availability
    appointments           booking/conflicts/cancel/reschedule/check-in/no-show + waiting list
    clinical               encounters, diagnoses, prescriptions (safety checks), lab workflow
    billing                invoices, simulated payments (Idempotency-Key required)
    fhir                   FHIR R4 mapping, export/import jobs, local read-only facade
    reports                de-identified extracts → analytics service
    admin                  users/roles, audit trail, access log, security summary, failed jobs, notification health
  jobs/                    outbox dispatcher, BullMQ workers, inline runner (no Redis), processors
scripts/
  build-openapi.ts         generates openapi.yaml from the routes and Zod schemas (CI fails on drift)
  capstone.ts              capstone demonstration → evidence/runs/capstone-result.json
  incident-drill.ts        five incident simulations → evidence/runs/incident-drill.json
  e2e-stack.mjs            starts API + worker + analytics + FHIR mock for Playwright
```

Scripts: `dev`, `dev:worker`, `build`, `start`, `start:worker`, `migrate`, `seed`, `db:reset`, `test`,
`test:coverage`, `lint`, `typecheck`, `format`, `openapi`, `openapi:check`, `capstone`, `incident-drill`.

Tests (`tests/`): `unit/` pure logic (time zones/DST, state machines, permissions, prescription/lab rules, FHIR
mapping, configuration); `api/` integration against a real PostgreSQL with the real Python services:
`appointments` (capstone race test), `privacy` (RBAC, IDOR, break-glass, consent, audit immutability),
`patients`, `clinical`, `billing`, `fhir`, `auth`, `operations`, `platform` (incl. "every documented operation exists").
