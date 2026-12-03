# INC-4 — Database outage (drill)

**Severity:** SEV2 · **Status:** resolved, fix shipped · **Evidence:** `evidence/runs/db-outage-drill-before-fix.txt`, `evidence/runs/db-outage-drill.txt`

## Summary
PostgreSQL was stopped while the API was serving traffic (`scripts/drills/db-outage.sh`).

## Detection
`/ready` → 503 `{"database":"fail"}` immediately (alert: `/ready` failing for 2 minutes); `/health` stayed 200, so the
orchestrator did not restart-loop the API.

## Impact
No clinical writes were possible for the duration (by design: every write is one transaction; nothing half-written).
**Defect found:** API calls returned `500 INTERNAL_ERROR`, which clients and monitors treat as a bug, not as a
temporary condition, and the 5xx-rate alert would have paged for the wrong reason.

## Fix
`middleware/error-handler.ts` maps connection-level errors (`ECONNREFUSED`, `57P01`, `08006`, "Connection terminated"…)
to `503 SERVICE_UNAVAILABLE` with `Retry-After: 5`. Regression test:
`platform.test.ts › INCIDENT DRILL (database outage) …`. Re-run after the fix: 503 during the outage, recovery in 1 s
after restart without restarting the API (the pool reconnects).

## Prevention
Backups and the restore drill (RTO measured in seconds at this data size, RPO ≤ 24 h); managed Postgres with
point-in-time recovery recommended for production.
