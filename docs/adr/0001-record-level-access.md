# ADR 0001 — Record-level access returns 404 and is always logged

Status: accepted

## Context and decision

Role checks alone would let any doctor read any patient. Every patient-data path calls requirePatientAccess, which resolves a basis (self, care team, break-glass, administrative, lab, billing) and a scope. No basis → 404 so ids cannot be probed; wrong scope → 403. Every decision is written to an append-only record_access_log that patients can read.

## Consequences

One extra indexed query per request (care_team_user_idx); 404 can confuse staff, so the UI offers break-glass with a reason.
