# MediCore analytics (Assessments 05 and 06)

FastAPI, Python 3.13, Pydantic v2. Stateless: the API sends **de-identified** rows; nothing is stored here.
It reports on operations and never produces diagnoses or treatment recommendations.

## Reports (Assessment 06) — `POST /v1/reports/*` (service JWT from the API, scope `analytics:compute`)

| Endpoint | Computes |
| --- | --- |
| `utilization` | booked vs scheduled minutes per doctor/department, cancellation and no-show rates |
| `wait-times` | check-in → seen: median and p90 per department; impossible/missing timings counted and excluded |
| `lab-turnaround` | order → result hours per test, share within target, open orders past target |
| `population` | age band × sex and city counts with **small-cell suppression** (`<5`) |

## Clinical data processing (Assessment 05)

`app/processing/pipeline.py` validates synthetic lab and appointment datasets:
unit normalisation and conversion against reference metadata (`reference.py`), plausibility ranges, reference-range
flags, ISO timestamps **with offsets** (naive times are rejected), local schedule times converted with their IANA
zone (DST gaps rejected), duplicates, missing values (`""`, `NA`, `null`…). Every row ends up either accepted or in
the quarantine list **with its row number and all reasons**.

```bash
python -m app.processing.cli labs samples/labs.csv --out samples/labs-report.json
python -m app.processing.cli appointments samples/appointments.csv --out samples/appointments-report.json
python bench.py        # correctness checks + throughput (100k lab rows, 50k appointments, 200k population rows)
```

Sample input/output: `samples/*.csv`, `samples/*-report.json`, `samples/*-summary.json`, `samples/bench-result.json`.
The same pipeline is exposed as `POST /v1/datasets/labs/process` and `/v1/datasets/appointments/process`.

Run: `SERVICE_TOKEN_SECRET=… uvicorn app.main:app --port 8000`. Tests: `pytest` (stats, reports, pipeline, CLI, API
auth/validation). Lint: `ruff check . && ruff format --check .`.
