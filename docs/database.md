# Clinical relational database (Assessment 03)

PostgreSQL 16, five migrations in `apps/api/src/db/migrations` (checksummed; the runner refuses an edited migration
and holds an advisory lock so concurrent starts cannot migrate twice). ER diagram:

![ER diagram](diagrams/er-diagram.png)

| Migration | Tables |
| --- | --- |
| 001_identity | users, sessions, refresh_tokens (hashes), mfa_challenges (HMACs), idempotency_keys, **audit_events** |
| 002_patients | departments, staff_profiles, **patients**, allergies, **care_team_members**, **consents**, consent_events, **record_access_log** |
| 003_scheduling | provider_schedules, schedule_blocks, **appointments**, appointment_events, waitlist_entries |
| 004_clinical | **encounters**, **diagnoses**, medications (formulary), **medication_orders**, lab_tests, **lab_orders**, **lab_results** |
| 005_billing_operations | service_catalog, **invoices**, invoice_lines, invoice_payments, notifications, outbox_events, failed_jobs, fhir_links, fhir_exchanges |

## Integrity rules enforced by the database (not only the app)

| Rule | How |
| --- | --- |
| A doctor cannot have overlapping live appointments; neither can a patient | `EXCLUDE USING gist (provider_id WITH =, tstzrange(starts_at, ends_at) WITH &&) WHERE status IN (booked, checked_in, in_progress)` (+ the same on `patient_id`) |
| Working-hour blocks of one doctor cannot overlap | exclusion constraint on `(provider_id, weekday, time range)` |
| A diagnosis, prescription, lab order or result cannot belong to a different patient than its encounter/order | composite FKs `(encounter_id, patient_id) → encounters(id, patient_id)`, `(lab_order_id, patient_id) → lab_orders(id, patient_id)` |
| Lab results are never edited or deleted; one current version per order | trigger `lab_results_guard` (only `is_current true→false` allowed), partial unique index |
| Audit trail, access log, consent and appointment history are append-only | `reject_change()` triggers on UPDATE/DELETE (and TRUNCATE) |
| Only synthetic patients | `is_synthetic boolean NOT NULL DEFAULT true CHECK (is_synthetic)` |
| Every staff role uses MFA | `CHECK (role = 'patient' OR mfa_enabled)` |
| Break-glass access always has a reason and an expiry | `CHECK (relationship <> 'break_glass' OR (reason IS NOT NULL AND length(reason) >= 10 AND ends_at IS NOT NULL))` |
| State consistency | e.g. `status <> 'finished' OR ended_at IS NOT NULL`, `status = 'verified' → verified_at`, `paid_minor ≤ total_minor`, `status = 'paid' → paid_minor = total_minor`, one live invoice per encounter |
| Value domains | ICD-10-shaped codes, dose > 0, frequency 1–6, duration 1–90, units/routes enums, phone/email/MRN formats |

## Concurrency, duplicates and retries

- Status changes: `SELECT … FOR UPDATE` + `UPDATE … WHERE status = <old>`; explicit state machines (`lib/state.ts`).
- Demographics and encounter notes: optimistic concurrency with `version` and `If-Match` (412 on stale).
- Creates: `Idempotency-Key` (stored response replayed; different body → 422); payments require it.
- Jobs: outbox rows claimed with `SKIP LOCKED`; notifications deduplicated by `dedupe_key`; FHIR pushes are
  conditional updates keyed on MediCore identifiers; waiting-list offers check the slot is still free and not offered.
- Tests: 12 simultaneous bookings → exactly one (`appointments.test.ts`); a direct SQL insert that overlaps is
  rejected with `23P01`; wrong-patient result insert rejected with `23503`; append-only tables reject UPDATE/DELETE/TRUNCATE.

## Indexes (for the measured query patterns)

Appointments by `(provider_id, starts_at)`, `(patient_id, starts_at desc)`, `(department_id, starts_at)`,
`(status, starts_at)`; keyset pagination on `(created_at desc, id desc)` for patients, audit and access logs;
`care_team_user_idx (user_id, patient_id)` for every record-level access check; partial indexes for queued
notifications, waiting entries, open outbox rows and denied access.

## Seed data

`src/db/seed.ts` (idempotent): 4 departments (one in Europe/London), 9 staff, 3 portal patients, 60 synthetic
patients from a deterministic generator, 30 days of appointment/encounter/lab history for the reports, a formulary
of 8 medicines and a catalogue of 7 lab tests with LOINC codes and unit conversions.
