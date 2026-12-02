# Known limitations, mocks and assumptions

**Mocked / sandboxed (not production integrations):**

| Area | What is used | Real-world equivalent not implemented |
| --- | --- | --- |
| FHIR server | local FHIR R4 mock (`services/fhir-mock`), switchable to a public **test** server | conformant certified EHR endpoint, SMART-on-FHIR auth, profiles/terminology validation |
| Email | Mailpit SMTP sandbox locally; log-only when `SMTP_URL` is unset (Render) | real provider with SPF/DKIM |
| SMS / MFA codes | logged sandbox; codes shown on screen when `MFA_DEV_ECHO=true` (off in production config) | SMS gateway or authenticator app / WebAuthn |
| Payments | `*_simulated` methods only, no provider | payment gateway, insurance claims |
| Medicines, lab tests, ICD-10 codes | small synthetic formulary and catalogue; codes are format-checked, not validated against ICD-10 | full terminology services, drug interaction checking |

**Clinical scope.** Prescription checks are input validation (dose limits, units, routes, allergy class, duplicates),
not clinical decision support. There are no drug–drug interactions, renal dosing, pregnancy checks, dispensing or
administration records. Analytics never diagnose or advise.

**Other limitations:**
- Single-organisation, single-currency (INR) system; no multi-site tenancy.
- Doctor working hours are weekly patterns; one-off extra sessions are not modelled (blocked time is).
- The waiting list offers a freed slot to one patient at a time; no priority/urgency scoring.
- Audit/access logs are kept forever in the database (no archival/partitioning job); long-term legal retention via
  write-once object storage is documented but not automated.
- Break-glass access is reviewed manually (listed and emailed); no automatic escalation workflow.
- Render free plan: services sleep after 15 minutes (first request ≈ 1 minute); no Redis (inline job runner, one
  instance); the shared free Postgres has no managed backups or point-in-time recovery.
- Response bodies in the OpenAPI document are generic envelopes plus examples, not full schemas.
- Accessibility was checked with semantic markup, labels and keyboard use, not with an external audit.

**Assumptions:** synthetic data only (enforced by a database CHECK); all times stored in UTC; Indian Standard Time is
the default clinic zone; one live invoice per encounter.
