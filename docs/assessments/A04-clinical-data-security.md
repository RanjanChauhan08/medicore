# Assessment 04 — Clinical data security

**Objective:** Least-privilege RBAC, record-level authorization, consent checks, secure sessions, audit logging and protection against insecure direct object references.

## Implementation

- `apps/api/src/lib/{permissions,access,consent}.ts`
- apps/api/src/middleware/auth.ts, modules/auth/
- `apps/api/src/modules/patients/service.ts (break-glass, access log, consents)`
- `docs/security.md`

## Design decisions

- 404 for no relationship (no id probing), 403 for wrong scope, every decision logged in record_access_log.
- Administrators see no patient data; reception/billing never see clinical content; the lab sees identification only.
- Break-glass: reason, 4 h expiry, audit, admin alert, visible to the patient.
- Sessions: MFA for all staff (DB CHECK), refresh rotation with reuse detection, lockout, re-auth for sensitive actions, httpOnly cookies.

## Setup and usage

```
Sign in as dr.mehta@ and open Ravi Shah's record URL; then admin@ → Access & security.
```

## Tests

- apps/api/tests/api/privacy.test.ts (15)
- auth.test.ts (6)
- unit/pure.test.ts › least privilege

## Evidence

- evidence/runs/incident-drill.json (A)
- evidence/runs/capstone-result.json
- evidence/screenshots/04, 14

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
