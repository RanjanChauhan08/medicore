# Assessment 06 — FastAPI clinical analytics

**Objective:** Appointment utilization, wait-time, lab turnaround and synthetic population reporting endpoints; no diagnoses or treatment recommendations.

## Implementation

- `services/analytics/app/{main,reports,stats,schemas,auth}.py`
- `apps/api/src/modules/reports/routes.ts (de-identified extracts, capacity in local zones)`
- `apps/web/src/components/admin/Reports.tsx`

## Design decisions

- De-identified rows only; small-cell suppression; null (not 0) for undefined rates; impossible timings excluded and counted; disclaimer on every response.
- Service JWT (60 s, audience + scope); strict Pydantic models.

## Setup and usage

```
uvicorn app.main:app --port 8000; admin@ → Reports
```

## Tests

- services/analytics/tests/test_api.py, test_stats_reports.py
- apps/api/tests/api/operations.test.ts › reports (incl. analytics down → 503)

## Evidence

- evidence/screenshots/13-admin-reports.png
- evidence/test-runs/python-tests.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
