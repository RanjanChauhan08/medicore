# Testing (Assessment 12 and every assessment's test requirement)

| Suite | Tool | Count | What it covers |
| --- | --- | --- | --- |
| API unit | Vitest | 19 | time zones & DST gaps/overlaps, slot fitting, state machines, versions, RBAC matrix, prescription rules, lab interpretation, FHIR mapping/validation, billing amounts, configuration & secrets |
| API integration | Vitest + Supertest, **real PostgreSQL**, real analytics + FHIR mock | 91 | every module; see below |
| Web | Vitest + Testing Library (jsdom), route handlers (node) | 38 | all six role areas, client validation, server errors shown, break-glass flow, BFF proxy (token, Idempotency-Key, If-Match, CSRF, allow-list, 401/503), middleware routing per role |
| Python | pytest | 26 | statistics, reports, processing pipeline, CLI, API auth/validation, FHIR mock |
| End-to-end | Playwright (desktop + mobile), full stack | 11 | sign-in per role, area isolation, booking/cancel, break-glass audited, lab mismatch → fix → verify → patient sees, unsafe prescription refused, registration, admin reports/audit |

Runs: `evidence/test-runs/*.txt` (and CI artifacts: JUnit XML + coverage).

## Privacy and workflow tests required by Assessment 12

| Requirement | Tests |
| --- | --- |
| Appointment collisions | `appointments.test.ts`: overlap 409 (same start and partial overlap), patient double booking, **12 parallel requests → 1 booking**, direct SQL overlap rejected (23P01), atomic reschedule, idempotent replay |
| Role boundaries | `privacy.test.ts`: reception/billing/admin get 403 for clinical data; nurses cannot prescribe; lab cannot verify; admin sees no patient; `patients.test.ts`: only reception registers |
| Consent changes | `privacy.test.ts`: no treatment consent → encounter refused; communications withdrawn → message suppressed; `fhir.test.ts`: revoking after the export request blocks the job; `patients.test.ts`: consent history append-only, staff method rules |
| Invalid prescriptions | `clinical.test.ts`: unknown medicine, unit, route, single dose high/low, daily dose, allergy (and override with reason), duplicate therapy, malformed body, drafts block finishing |
| Missing lab data | `clinical.test.ts`: missing value, text value, wrong unit, implausible value, results before processing; Python pipeline: missing/`NA`/non-numeric/naive timestamps |
| Audit generation | `privacy.test.ts`: denied access logged, break-glass audited + admin alert, notes text never in the audit, audit/access/consent/appointment history reject UPDATE/DELETE/TRUNCATE; `patients.test.ts`: registration audited |
| Cross-patient access | `privacy.test.ts`: doctor outside care team → 404 on 5 endpoints + logged; patient → 404 on another patient's patient/encounter/lab order/appointment; `billing.test.ts`: invoices; `fhir.test.ts`: export of another doctor's patient |

## Test data and isolation

Global setup drops and rebuilds the test schema from the migrations and loads the seed; Python services are
started on test ports. Each test creates its own patients and books on a date with no other appointments
(`freeDate()`), so tests never depend on each other's data. Redis test DB is flushed per file.

## Commands

See the README. Coverage: `npm run test:coverage` (API 90 % lines, web 71 %, analytics 95 %, FHIR mock 84 %), `pytest --cov=app`.
