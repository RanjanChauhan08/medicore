# Assessment 01 — Healthcare role-based frontend

**Objective:** Separate patient, clinician, receptionist, lab, billing and administrator experiences; sensitive information only where role and record relationship permit.

## Implementation

- `apps/web/src/app/{patient,reception,clinic,lab,billing,admin}/`
- apps/web/src/middleware.ts, lib/auth/roles.ts, lib/auth/server-session.ts (area guard per role)
- `apps/web/src/app/api/bff/[...path]/route.ts (BFF, httpOnly cookies, CSRF Origin check, allow-list)`
- `apps/web/src/components/{patient,reception,clinic,lab,billing,admin,shared}/`

## Design decisions

- Each role has its own area; the middleware and a server-side layout guard both enforce it.
- The UI hides what a role cannot do, but the API is the control: reception never receives clinical fields, the lab gets identification only, a clinician outside the care team gets 404 and is offered audited break-glass.
- Loading, empty and error states everywhere; API error messages shown next to forms; two-step confirmations instead of browser dialogs; labelled, keyboard-operable controls; responsive (mobile Playwright project).

## Setup and usage

```
cd apps/web && npm run dev (API running) — or docker compose up; sign in with the demo accounts in the README.
```

## Tests

- apps/web/tests/components/{roles,staff}.test.tsx (15)
- apps/web/tests/api/routes.test.ts (15: BFF, sign-in, middleware per role)
- apps/web/tests/unit/rules.test.ts (8)
- apps/web/tests/e2e/*.spec.ts (11, full stack)

## Evidence

- evidence/screenshots/00–16
- evidence/test-runs/web-unit.txt, web-e2e.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
