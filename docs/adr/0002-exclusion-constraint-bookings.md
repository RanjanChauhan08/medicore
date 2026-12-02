# ADR 0002 — Database-enforced no-overlap bookings

Status: accepted

## Context and decision

Application checks race under concurrency. A btree_gist exclusion constraint on (provider_id, tstzrange) for live statuses makes overlaps impossible; the service still checks hours and slots for helpful errors and maps 23P01 to 409.

## Consequences

Requires the btree_gist extension; cancelled/no-show rows are excluded by the WHERE clause so slots are freed.
