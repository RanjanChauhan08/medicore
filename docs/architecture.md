# Architecture

![Architecture](diagrams/architecture.png)

| Component | Technology | Responsibility |
| --- | --- | --- |
| Web (`apps/web`) | Next.js 15, React 19, Tailwind, TanStack Query | Six role areas; BFF proxy keeps tokens in httpOnly cookies; never the security control |
| API (`apps/api`) | Express 5, TypeScript, `pg`, Zod, pino, prom-client | Authentication, RBAC + record-level access, consent, scheduling engine, clinical workflow, billing, audit |
| Worker (same image) | BullMQ (or inline runner) | Transactional outbox → notifications, waiting-list offers, FHIR export/import, reminders |
| Analytics (`services/analytics`) | FastAPI, Pydantic | Operational reports on de-identified rows; dataset processing pipeline |
| FHIR mock (`services/fhir-mock`) | FastAPI | Local FHIR R4 server for synthetic exchange and fault injection |
| PostgreSQL 16 | | Source of truth; integrity enforced by constraints, exclusion constraints and triggers |
| Redis 7 | | Queues and rate limits (optional: `JOB_BACKEND=inline` runs without it) |

## Module boundaries (API)

`routes.ts` (HTTP: validation, permission, status codes) → `service.ts` (business rules, transactions) →
`lib/*` (shared policy: `access`, `consent`, `state`, `schedule`, `audit`, `notify`, `outbox`). Services never
read `req`; they receive an `Actor` (`lib/context.ts`) with id, role, session, request id and IP for auditing.

## A user journey, browser to database and back (book an appointment)

![Booking sequence](diagrams/booking-sequence.png)

1. Reception picks a slot: `GET /api/bff/providers/{id}/availability?date=…` → the BFF adds the bearer token →
   the API loads the doctor's weekly hours (wall-clock, IANA zone), removes booked/blocked/past slots and returns UTC
   instants plus local labels (`lib/schedule.ts`).
2. `POST /api/bff/appointments` with an `Idempotency-Key` → BFF checks the Origin (CSRF) → API: `authenticate`
   (token + live session + role re-read from the DB) → `requirePermission('appointments:book')` → Zod validation
   (instants must carry an offset) → `idempotent` middleware.
3. `appointmentService.book` opens one transaction: patient visible to the caller (a patient may only book for
   themselves; otherwise 404), doctor active, time in the future and within the horizon, inside a working block on the
   slot grid (checked in the doctor's zone), not blocked; `INSERT` — PostgreSQL's exclusion constraint
   `appointments_no_provider_overlap` makes overlapping live bookings impossible even under races (→ 409); the doctor
   joins the care team; a status event, an audit row and an outbox event are written in the same transaction.
4. The worker claims the outbox row (`FOR UPDATE SKIP LOCKED`) and sends a confirmation only if the patient's
   *communications* consent is granted at send time.
5. The API answers 201 with the appointment (UTC + doctor-local time); the BFF streams it back; TanStack Query
   refreshes the lists.

## Data flow

![Data flow](diagrams/data-flow.png)

## Key decisions (ADRs)

- [0001 Record-level access with 404 and an access log](adr/0001-record-level-access.md)
- [0002 Database-enforced no-overlap bookings](adr/0002-exclusion-constraint-bookings.md)
- [0003 Wall-clock schedules in IANA zones](adr/0003-time-zones.md)
- [0004 Composite foreign keys against wrong-patient data](adr/0004-composite-patient-keys.md)
- [0005 Transactional outbox and idempotent jobs](adr/0005-outbox.md)
- [0006 Local FHIR mock with conditional updates](adr/0006-fhir-mock.md)
- [0007 BFF with httpOnly cookies](adr/0007-bff.md)
- [0008 OpenAPI generated from code](adr/0008-generated-openapi.md)
