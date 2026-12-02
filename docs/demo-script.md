# Demo script (≈ 12 minutes) and live-review notes

1. **Login & roles** (1 min): `/login` shows "Synthetic data". Sign in as `reception@` (MFA code shown) → Front desk.
   Try `/clinic` → Forbidden.
2. **Registration & booking** (2 min): Patients → register a patient (try a future DOB → field error; register the
   same name/DOB twice → duplicate warning). Book appointment → Dr Mehta → a free slot (times in Asia/Kolkata).
   Book the same slot again for another patient → **409 "already has an appointment"**.
3. **Patient portal** (1.5 min): `asha.patient@` → record (verified result, allergy), Consents & privacy → withdraw
   *data sharing*, see **who accessed the record**.
4. **Clinician** (3 min): `dr.rao@` → My patients → Ravi Shah → encounter in progress → prescribe Paracetamol 1000 mg
   × 6/day → **daily limit refused**; 3/day → draft → Sign. Lab results.
   `dr.mehta@` → open Ravi's record URL → **No access** (404, logged) → break-glass with a reason → access banner.
5. **Lab** (1.5 min): `lab@` → Potassium for Ravi → enter result with Asha's MRN → **"NOT saved"**; correct MRN →
   saved; `dr.rao@` verifies → Ravi sees it.
6. **Admin** (2 min): `admin@` → Reports (utilisation, waits, lab turnaround, suppressed population) → Access &
   security (denied attempts, break-glass list) → Audit trail → Jobs & integrations (FHIR exchanges, notifications).
7. **Code walk** (1 min): `lib/access.ts`, migration 003 exclusion constraint, `appointments.test.ts` capstone test.

## Trace one journey (browser → database → back)
Booking: `SlotPicker` → `/api/bff/providers/{id}/availability` → `directory/routes.ts` → `lib/schedule.ts`;
`POST /api/bff/appointments` → `appointments/routes.ts` → `appointmentService.book` → `INSERT` (exclusion
constraint) → outbox → worker → notification. See `docs/architecture.md`.

## Likely "small change" requests and where to make them
| Request | Change |
| --- | --- |
| Patients may cancel up to 24 h before | `PATIENT_CANCEL_CUTOFF_HOURS=24` (config) — test in `appointments.test.ts` |
| Nurses may verify results | add `'nurse'` to `labs:verify` in `lib/permissions.ts` (+ privacy test; triggers clinical review) |
| New lab test | seed row in `lab_tests` (unit, alt unit/factor, ranges, LOINC) — no code change |
| Break-glass lasts 2 h | `BREAK_GLASS_HOURS=2` |
| Add a field to registration | migration (new file) + `registerSchema` + `toPatient` + form; `npm run openapi` |

## Controlled failure the evaluator may introduce
Stop the database (`docker compose stop db`), kill the FHIR mock, set `failureRate` on the mock, break SMTP, or revoke a
consent mid-flow — the incident drill (`npm run incident-drill`) and `scripts/drills/db-outage.sh` show the expected
behaviour and where to look (logs by request id, `/ready`, admin screens).
