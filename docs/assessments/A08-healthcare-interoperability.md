# Assessment 08 — Healthcare interoperability

**Objective:** Public/test FHIR endpoint or local FHIR mock for synthetic Patient, Appointment, Encounter and Observation; email/SMS sandbox notifications.

## Implementation

- `services/fhir-mock/`
- `apps/api/src/modules/fhir/{mapper,client,service,routes}.ts`
- apps/api/src/lib/{channels,notify}.ts, jobs/processors.ts
- `docs/interoperability.md`

## Design decisions

- Local mock clearly labelled as a mock; real HTTP; conditional updates keyed on MediCore identifiers (idempotent retries); content-hash skip; consent re-checked at job time; validated, idempotent imports; HTEST security label.
- Notifications: Mailpit/log sandbox, consent-aware, deduplicated, no clinical content.

## Setup and usage

```
docker compose up fhir-mock mailpit; dr.mehta@ → patient → Export; reception@ → FHIR import syn-pat-1
```

## Tests

- apps/api/tests/api/fhir.test.ts (7, against the running mock incl. outage)
- services/fhir-mock/tests (6)
- privacy.test.ts › messages suppressed without consent

## Evidence

- evidence/runs/incident-drill.json (D)
- evidence/screenshots/16-admin-operations.png

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
