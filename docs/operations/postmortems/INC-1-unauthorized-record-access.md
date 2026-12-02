# INC-1 — Unauthorised record access attempts (simulated)

**Severity:** SEV1 (privacy) · **Status:** resolved (drill) · **Evidence:** `evidence/runs/incident-drill.json` (A), `apps/api/tests/api/privacy.test.ts`

## Summary
A nurse account (Anita Thomas, General Medicine) repeatedly tried to open the record of a Cardiology patient
(Ravi Shah, MRN100002) with whom she has no care relationship.

## Detection
`GET /api/v1/admin/security/summary?hours=1&threshold=5` flagged the account (`denied: 6, suspicious: true`);
`medicore_record_access_total{outcome="denied",basis="none"}` jumped. Each attempt has a `record_access_log` row
(resource, request id, IP).

## Impact
None: every request returned **404** (indistinguishable from a non-existent record) and no clinical data left the
API. Verified by the access log (`outcome = denied` for all six) and by the absence of any `allowed` row for that
actor and patient.

## Timeline (UTC, drill)
14:39:13 six denied reads · 14:39:13 security summary flags the actor · +5 min IC notified, DPO informed ·
+10 min account disabled by the administrator (`PATCH /admin/users/{id}` → sessions revoked at once) ·
+30 min interview: curiosity about a neighbour (synthetic scenario) · account re-enabled after training.

## Root cause
Human behaviour; the control worked. Contributing factor: nothing proactively alerted the administrator.

## Fix and prevention
- Alert rule: any actor with ≥ 5 denied reads in 1 h, or > 20 denied reads hospital-wide in 1 h (documented in
  `docs/deployment.md`); break-glass uses are listed for review and alert administrators by email.
- Regression tests: `privacy.test.ts › a doctor outside the care team gets 404 … and the attempt is logged`,
  `› the security summary flags staff with repeated denied attempts`.
- Patients can see refused attempts in their own access log.
