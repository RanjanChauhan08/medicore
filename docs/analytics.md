# Analytics and clinical data processing (Assessments 05 and 06)

See `services/analytics/README.md` for endpoints and commands. Principles:

- **No diagnoses or treatment advice.** Reports describe operations: utilisation, waiting, lab turnaround and the
  synthetic population; every response carries a disclaimer.
- **De-identification at the source.** The API sends rows without names, MRNs or contact details; population
  counts below `minCellSize` (default 5) are suppressed.
- **Correct statistics.** Linear-interpolated percentiles (verified by hand in tests and `bench.py`); rates are
  `null` (not 0) when the denominator is 0; impossible timings (negative or > 24 h waits) are excluded and counted.
- **Validation.** Strict Pydantic models (unknown fields rejected, ranges, enums); field-level 422 errors with a
  request id; service JWT required (60 s, audience and scope checked).

## Processing pipeline results on the samples

`samples/labs.csv` (19 rows): 10 accepted, 9 quarantined — missing value ×2 (`""`, `NA`), non-numeric, wrong unit for
potassium, implausible haemoglobin 135 g/dL, unknown test, naive timestamp, result before collection, duplicate.
Glucose in mmol/L and creatinine in µmol/L are converted to mg/dL; `MG/DL` spelling is normalised.

`samples/appointments.csv` (11 rows): 6 accepted; quarantined: a London time in the 2027 spring-forward gap, an
unknown time zone, an unknown status, a duplicate id, a completed visit without a seen time.

## Benchmark (`python bench.py`, results in `samples/bench-result.json`)

| Workload | Rows | Throughput (container, 1 vCPU) |
| --- | --- | --- |
| Lab pipeline (2 % malformed on purpose → exactly 2 000 quarantined) | 100 000 | ≈ 150 000 rows/s |
| Appointment pipeline (zone conversion) | 50 000 | ≈ 200 000 rows/s |
| Population report with suppression | 200 000 | ≈ 600 000 rows/s |
