# Assessment 15 — Healthcare incident simulation

**Objective:** Investigate unauthorized record access, appointment conflict, delayed notifications, database outage and incorrect lab result association; incident report and evidence.

## Implementation

- `apps/api/scripts/incident-drill.ts`
- `scripts/drills/db-outage.sh`
- `docs/operations/postmortems/INC-1…INC-5`
- `docs/operations/{runbook,incident-response}.md`

## Design decisions

- Each drill injects a controlled failure, shows detection, confirms containment; the database-outage drill found a real defect (500 instead of 503), fixed with a regression test.

## Setup and usage

```
cd apps/api && npm run incident-drill ; sh scripts/drills/db-outage.sh
```

## Tests

- platform.test.ts › database outage
- privacy/appointments/clinical/operations tests referenced in each post-mortem

## Evidence

- evidence/runs/incident-drill.json
- evidence/runs/db-outage-drill*.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
