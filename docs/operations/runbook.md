# Runbook

| Symptom | Check | Action |
| --- | --- | --- |
| `/ready` = 503 | `docker compose ps`, `logs db api` | Database down: restart `db`; the API refuses work (no half-written records) and recovers on its own when the DB returns (drill: `scripts/drills/db-outage.sh`) |
| `/ready` = degraded (Redis) | `logs redis` | Clinical work continues; jobs wait in the PostgreSQL outbox and are dispatched when Redis returns |
| Spike in denied record access | Admin → Access & security; `medicore_record_access_total{outcome="denied"}` | Follow INC-1 post-mortem: identify the actor, disable if needed (sessions end at once), review their allowed reads in the access log |
| Break-glass used | Admin → Access & security | Ask the clinician's lead to confirm the reason within 24 h; escalate if unjustified |
| Booking 409 complaints | `medicore_appointment_bookings_total{outcome="conflict"}`, appointment history | Expected under contention (two people chose the same slot); see INC-2 |
| Notifications delayed | Admin → Jobs & integrations (delayed list, outbox backlog), worker logs, Mailpit/SMTP | Fix SMTP/worker; failed jobs → Retry (idempotent, never double-sends). INC-3 |
| FHIR exports failing | Admin → Jobs & integrations → FHIR exchanges | Server down or rejecting: retry later; `force: true` re-sends everything after a server restore |
| Analytics 503 | `analytics` container | Restart it; nothing else is affected (reports only) |
| Result entered against the wrong patient (reported) | lab order results history, audit `lab.*` | Amend with a reason (never delete); notify the ordering doctor; follow INC-5 |
| Staff locked out | wait 15 min or admin re-enables | |

Read-only SQL:

```sql
SELECT created_at, actor_role, resource, basis, outcome FROM record_access_log WHERE patient_id = '<id>' ORDER BY id DESC LIMIT 50;
SELECT action, entity_type, entity_id, request_id, created_at FROM audit_events WHERE request_id = '<request id>';
SELECT status, count(*) FROM notifications GROUP BY 1;
SELECT from_status, to_status, actor_id, created_at FROM appointment_events WHERE appointment_id = '<id>' ORDER BY id;
```
