# INC-3 — Delayed appointment notifications (simulated SMTP outage)

**Severity:** SEV2 · **Status:** resolved (drill) · **Evidence:** `evidence/runs/incident-drill.json` (C), `operations.test.ts`

## Summary
The SMTP sandbox was unreachable (`ECONNREFUSED`); confirmations stayed `queued` for 15+ minutes.

## Detection
`GET /api/v1/admin/notifications` listed the message under `delayed` (queued > `NOTIFICATION_DELAY_ALERT_SECONDS`);
`last_error` showed `connect ECONNREFUSED`; the outbox backlog and `jobs_processed_total{outcome="failed"}` rose.

## Impact
Patients did not receive confirmations on time. Bookings themselves were unaffected (notifications are queued in
the same transaction as the booking through the outbox and sent afterwards).

## Root cause
Mail transport outage. Contributing: delay was only visible on request — no alert.

## Fix
SMTP restored → the next attempt sent the message (`{"sent": true}`); exhausted jobs are retried from Admin → Jobs &
integrations. Retrying is safe: `sendNotification` skips messages already `sent`, and `dedupe_key` prevents duplicates
(test: `operations.test.ts › a notification is sent once even if the job runs twice`). The mail transport is now
re-created when the configuration changes (it was cached forever).

## Prevention
Alert when any notification is queued > 5 min; consent is re-checked at send time, so a delayed message is never sent
after a patient withdrew communications consent.
