# Assessment 05 — Python clinical data processing

**Objective:** Process synthetic lab and appointment datasets, validate units and reference metadata, generate operational reports, handle malformed or missing values safely.

## Implementation

- `services/analytics/app/processing/{reference,pipeline,cli}.py`
- `services/analytics/samples/`
- `services/analytics/bench.py`

## Design decisions

- Every row is either accepted (normalised, converted, flagged) or quarantined with its row number and all reasons; nothing is guessed (naive timestamps rejected, DST-gap local times rejected).
- Same pipeline as CLI and API endpoint.

## Setup and usage

```
python -m app.processing.cli labs samples/labs.csv --out samples/labs-report.json ; python bench.py
```

## Tests

- services/analytics/tests/test_processing.py (7)
- bench.py correctness asserts

## Evidence

- services/analytics/samples/*-report.json, *-summary.json, bench-result.json
- evidence/test-runs/python-tests.txt

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
