# Assessment 07 — Appointment and care workflow engine

**Objective:** Provider availability, time zones, booking conflicts, cancellations, waiting lists, encounter lifecycle and controlled prescription/lab workflow transitions.

## Implementation

- `apps/api/src/lib/{schedule,state}.ts`
- `apps/api/src/modules/appointments/service.ts (booking, cancel, reschedule, check-in, no-show, waiting list, reminders)`
- `apps/api/src/modules/clinical/{encounters,prescriptions,labs}.ts`
- `docs/workflow-engine.md`

## Design decisions

- Wall-clock hours in IANA zones, DST-aware slots; booking rules; DB-enforced conflicts; explicit state machines with guarded updates; atomic reschedule; idempotent waiting-list offers with expiry.

## Setup and usage

```
reception@ → Book; patient@ → Appointments; dr.rao@ → encounter; lab@ → worklist
```

## Tests

- appointments.test.ts (17)
- clinical.test.ts (16)
- unit/pure.test.ts › time zones and DST, state machines

## Evidence

- evidence/runs/capstone-result.json
- evidence/screenshots/02, 05, 07, 08

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
