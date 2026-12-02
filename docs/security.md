# Clinical data security and privacy (Assessment 04)

## Least-privilege RBAC

`apps/api/src/lib/permissions.ts` (the matrix is also served at `GET /api/v1/admin/permissions`).

| Role | Can | Cannot |
| --- | --- | --- |
| Patient | own record (verified results, confirmed diagnoses), book/cancel own appointments, own consents, own access log, own bills | anyone else's data |
| Receptionist | register/search patients, demographics, consents (in person/paper), appointments, check-in, waiting list, FHIR import | **any clinical content** (403) |
| Doctor | care-team patients' records, encounters, diagnoses, prescriptions, lab orders/verification, FHIR export, break-glass | records outside the care team (404) |
| Nurse | care-team records, vitals, check-in, specimen collection, break-glass | prescribing, diagnoses, verifying results |
| Lab technician | lab worklist; patient identification only (name, MRN, DOB) for open orders | contact details, notes, diagnoses |
| Billing officer | demographics, invoices, simulated payments | clinical content |
| Hospital administrator | users/roles, schedules, departments, audit and access logs, reports, jobs | **patient records** (administrators run the system, not care) |

The role is re-read from the database on every request, so a demotion or disable takes effect immediately; a role
change also revokes the user's sessions and ends their care-team memberships.

## Record-level authorization and IDOR protection

`lib/access.ts → requirePatientAccess(actor, patientId, scope, resource)` is called before every read or write of
patient data. It resolves the **basis** (self, care_team, break_glass, administrative, lab, billing) and the
**scope** (demographics, clinical, lab, billing):

- no relationship → **404** (indistinguishable from a missing record, so ids cannot be probed);
- relationship but wrong scope (e.g. reception asking for diagnoses) → **403**;
- every decision — allowed or denied — is written to the append-only `record_access_log` (who, role, resource,
  basis, outcome, request id, IP) and counted in `medicore_record_access_total{outcome,basis}`.

Lists use the same rule in SQL (`visiblePatientsClause`), so search results never contain other patients. Ids in
URLs are validated as UUIDs (400) before any query. Every child resource (encounter, lab order, prescription,
invoice, appointment) is checked through its patient.

## Break-glass emergency access

A doctor or nurse outside the care team may open a record in an emergency: a reason of ≥ 20 characters is
required, access lasts `BREAK_GLASS_HOURS` (4 h), the grant is audited (`record.break_glass`), every read is logged
with basis `break_glass`, administrators receive an alert, the patient sees it in their access log, and the
security summary lists every use for review. Break-glass cannot be used to add others to the care team.

## Consent checks (consent-aware workflows)

| Consent | Enforced where |
| --- | --- |
| treatment | starting an encounter, prescribing, ordering tests (`requireConsent` inside the transaction) |
| data_sharing | FHIR `$everything` and export request, **and again when the export job runs**; revoking blocks queued exports |
| communications | every patient message at send time (else `suppressed`); security codes are exempt |
| research | recorded and shown; not used by any feature |

Consents have a full append-only history (`consent_events`); patients change theirs in the portal (method
`portal`), staff must record `in_person` or `paper`.

## Secure sessions

15-minute HS256 access tokens; refresh tokens stored only as SHA-256 hashes, rotated on every use with reuse
detection (reusing an old token revokes the session); MFA (6-digit HMAC-stored codes, 5 attempts, 5-minute expiry)
mandatory for every staff role (database CHECK); 5 failed logins → 15-minute lock; identical errors for unknown
email and wrong password (timing-equalised); re-authentication within 5 minutes for sensitive actions (role
changes, staff creation, voiding invoices); logout and logout-all revoke server-side. In the browser, tokens are in
httpOnly, SameSite=Lax, Secure (prod) cookies behind a BFF that blocks cross-site writes by Origin.

## Audit logging

`audit_events` records every change (actor, role, action, entity, patient, before/after summary, request id, IP)
in the same transaction as the change; it is append-only (UPDATE/DELETE/TRUNCATE rejected by triggers, also on a
restored backup — checked by the restore drill). Clinical free text is **not** copied into the audit (only which
fields changed). Failed specimen matches are audited outside the transaction so the attempt is kept.

## Other controls

Input validation with Zod on every route (field-level errors, unknown fields rejected); parameterised SQL only;
errors in one safe shape, stack traces logged not returned; request logs omit query strings and bodies
(searches can contain names); `Cache-Control: no-store` on every API response; Helmet headers; rate-limited login;
secrets via `NAME_FILE` (Docker secrets) and never committed (gitleaks in CI); service-to-service JWT (60 s,
audience-scoped) to the analytics service; analytics receive de-identified rows only and suppress small counts;
non-root, read-only containers; database on an internal network with no published port in production.

## Retention

Audit events, access logs and consent history are kept for the life of the database (no deletion path exists);
encrypted backups are kept 30 days in production (`BACKUP_RETENTION_DAYS`). See `docs/deployment.md`.
