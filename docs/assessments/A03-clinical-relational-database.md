# Assessment 03 — Clinical relational database

**Objective:** Model patients, providers, departments, appointments, encounters, diagnoses, medication orders, lab orders/results, invoices, consents and audit records with clear relationships.

## Implementation

- `apps/api/src/db/migrations/001–005`
- `apps/api/src/db/migrate.ts (checksums, advisory lock), seed.ts`
- docs/database.md, docs/diagrams/er-diagram.png

## Design decisions

- Integrity in the database: exclusion constraints (no overlapping appointments), composite (id, patient_id) foreign keys (no wrong-patient children), immutable versioned lab results, append-only audit/access/consent/appointment history, synthetic-only CHECK, state consistency CHECKs.
- Concurrency: row locks + status-guarded updates, optimistic versions, idempotency keys, SKIP LOCKED job claiming.

## Setup and usage

```
npm run migrate (twice: the second run applies nothing) && npm run seed
```

## Tests

- appointments.test.ts (23P01 direct insert, 12 parallel bookings)
- clinical.test.ts (23503 wrong-patient result, immutable results)
- privacy.test.ts (append-only tables)
- CI job 'migrations'

## Evidence

- evidence/test-runs/api-tests.txt
- evidence/runs/migrations.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
