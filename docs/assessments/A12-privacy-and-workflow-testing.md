# Assessment 12 — Privacy and workflow testing

**Objective:** Test appointment collisions, role boundaries, consent changes, invalid prescriptions, missing lab data, audit generation and cross-patient access attempts.

## Implementation

- `apps/api/tests/api/{privacy,appointments,clinical,patients,billing,fhir}.test.ts`
- `docs/testing.md (requirement → test table)`

## Design decisions

- Tests run against a real PostgreSQL with the real Python services; each test uses its own patients and an empty day, so tests are independent.

## Setup and usage

```
cd apps/api && PYTHON=python3 npm test
```

## Tests

- 110 API tests, 38 web, 26 pytest, 11 Playwright

## Evidence

- evidence/test-runs/*.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
