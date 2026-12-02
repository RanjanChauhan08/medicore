# MediCore web (Assessment 01)

Next.js 15 (App Router) + React 19 + Tailwind CSS + TanStack Query + React Hook Form/Zod.

- **One area per role**: `/patient`, `/reception`, `/clinic` (doctor, nurse), `/lab`, `/billing`, `/admin`.
  `src/middleware.ts` and each area's `layout.tsx` (server-side `requireRole`) keep users in their own area.
- **Sessions**: tokens live only in httpOnly cookies; the browser talks to `/api/bff/*`, a server-side proxy that
  adds the bearer token, refreshes it, forwards `Idempotency-Key`/`If-Match`, blocks cross-site writes (Origin check)
  and only exposes the API areas the UI needs.
- **The UI is never the control**: hiding a button is convenience; the API enforces roles and record-level
  access. Screens handle loading, empty and error states and show the API's safe error messages next to the form.
- **Sensitive data shown only where permitted**: reception sees demographics/consents/appointments only; the lab
  sees identification only; clinicians see the record only on the care team (or via audited break-glass);
  patients see their verified results and who accessed their record.
- Accessibility: labelled controls, `aria-invalid`/`aria-describedby` errors, skip link, keyboard-operable two-step
  confirmations (no browser dialogs), responsive layout (mobile project in Playwright).

Tests: `tests/unit` (roles, navigation, validation), `tests/components` (role screens with mocked API),
`tests/api` (BFF proxy, sign-in route handlers, middleware), `tests/e2e` (Playwright, full stack; `EVIDENCE=1`
captures the screenshots in `evidence/screenshots`).
