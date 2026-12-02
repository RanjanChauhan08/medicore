# Assessment 02 — Hospital backend APIs

**Objective:** Patient registration, provider schedules, appointments, encounters, prescriptions, lab orders, results, billing and consent endpoints with validation and audit hooks.

## Implementation

- `apps/api/src/modules/{patients,directory,appointments,clinical,billing,fhir,reports,admin,auth,me}/`
- `apps/api/src/middleware/{validate,idempotency,auth,error-handler}.ts`
- `apps/api/src/lib/audit.ts (recordAudit in the same transaction as each change)`

## Design decisions

- Routes validate with Zod (unknown fields rejected, dotted field errors); services own transactions and rules.
- 93 operations; every change writes an audit event; one safe error shape; Idempotency-Key on creates, required for payments; If-Match on updates.

## Setup and usage

```
cd apps/api && npm run migrate && npm run seed && npm run dev; Swagger UI at /api/docs.
```

## Tests

- apps/api/tests/api/{patients,appointments,clinical,billing,fhir,auth,operations,platform}.test.ts

## Evidence

- evidence/test-runs/api-tests.txt
- docs/api/medicore.postman_collection.json
- evidence/runs/postman-newman.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
