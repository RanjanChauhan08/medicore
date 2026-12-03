# 2026-12-02 — Daylight-saving gap hid a whole working block (fixed in v1.0.1)

**Severity:** SEV3 · **Found by:** unit test while adding time-zone coverage · **Fixed in:** `v1.0.1` (hotfix branch from `v1.0.0`)

## What happened
For a doctor in Europe/London with hours 01:00–03:00, availability on 29 Mar 2026 (clocks go 01:00 → 02:00) was
**empty**: the 02:00 and 02:30 slots, which exist, were not offered.

## Root cause
`localDateTime()` rejected a block whose *start* time falls inside the DST gap (01:00 does not exist that night) and
the whole block was skipped, instead of starting at the first instant after the gap.

## Fix
Start such a block at the first valid instant (luxon shifts forward), keep slots spaced in real time, never offer a
non-existent local time. Regression test: `tests/unit/pure.test.ts › skips local times that do not exist on the
spring-forward day` expects `['02:00', '02:30']`.

## Process
Hotfix branch from the release tag → test first → fix → PR → merge `--no-ff` → tag `v1.0.1` → release pipeline
(staging) → production via approval; rollback = deploy `v1.0.0`. See `docs/git-workflow.md`.
