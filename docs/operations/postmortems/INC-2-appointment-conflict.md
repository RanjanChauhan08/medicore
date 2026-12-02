# INC-2 — Two patients booked into the same doctor slot (simulated)

**Severity:** SEV2 (care) · **Status:** prevented by design, verified · **Evidence:** `evidence/runs/incident-drill.json` (B), `evidence/runs/capstone-result.json`

## Scenario
Reception and two patients booked Dr Mehta's same 16:00 slot at the same moment (5 and 20 concurrent requests in the
drills; 12 in the automated test).

## Detection
Users received `409 APPOINTMENT_CONFLICT`; `medicore_appointment_bookings_total{outcome="conflict"}` increased.

## Impact
None. Exactly one appointment was stored each time (`SELECT count(*) … = 1`).

## Root cause analysis (why it cannot happen)
An application-level "is the slot free?" check is a race (both requests see the slot free, both insert). MediCore
does the check for a helpful message but relies on PostgreSQL: `EXCLUDE USING gist (provider_id WITH =,
tstzrange(starts_at, ends_at) WITH &&) WHERE status IN ('booked','checked_in','in_progress')`. The second insert
fails with `23P01`, mapped to 409. The same constraint on `patient_id` prevents a patient being in two places.

## Prevention
Regression tests: `appointments.test.ts › CAPSTONE: 12 simultaneous requests …`, `› the database itself refuses an
overlap even if the service checks are bypassed`, `› rescheduling is atomic`. Waiting-list offers use the same
booking path, so they cannot create overlaps either.
