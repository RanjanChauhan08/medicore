# Incident response and contacts

## Contacts (synthetic placeholders — replace for a real deployment)

| Role | Name | Contact | When |
| --- | --- | --- | --- |
| Incident commander (on call) | Platform on-call | +91 98000 00001 · oncall@medicore.example | every SEV1/SEV2, 24×7 |
| Privacy / data-protection officer | DPO (synthetic) | dpo@medicore.example | any suspected unauthorised access or disclosure (SEV1) |
| Clinical safety lead | Clinical lead (synthetic) | clinical-safety@medicore.example | wrong clinical data (lab association, prescription), appointment errors affecting care |
| Hospital administrator | Vikram Singh (demo account) | admin@medicore.test | user disable/enable, communications to staff |
| Hosting provider | Render / VM provider support | provider console | infrastructure outage |

## Severity

| SEV | Examples | Response |
| --- | --- | --- |
| 1 | patient data seen by someone without a reason; result attached to the wrong patient and viewed; data loss | page IC + DPO/clinical lead immediately; contain within 1 h; post-mortem within 5 days |
| 2 | booking or clinical workflow unavailable; notifications not delivered for > 1 h; database outage | page IC; status update every 30 min |
| 3 | degraded reports, one integration failing with retries | next business day |

## Steps

1. **Detect & declare**: alert, user report or drill. Open an `incident` issue (template), note the request ids.
2. **Contain**: e.g. disable the account (ends sessions at once), block a route at nginx, stop the worker, put the
   FHIR target in maintenance — never delete audit or access log rows (they cannot be deleted anyway).
3. **Investigate** with the access log, audit trail (by `request_id`), appointment/lab history and JSON logs.
4. **Fix** with a test that reproduces the issue (hotfix workflow in `docs/git-workflow.md`), deploy, verify.
5. **Notify**: privacy incidents go to the DPO, who decides on patient/authority notification (synthetic here).
6. **Post-mortem** (blameless) in `docs/operations/postmortems/`: timeline, impact, root cause, fix, regression
   test, prevention.

Simulations of the five required incidents: `npm run incident-drill` (API) and `scripts/drills/db-outage.sh`;
results in `evidence/`; write-ups in `postmortems/`.
