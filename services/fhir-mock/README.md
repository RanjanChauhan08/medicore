# Local FHIR R4 mock (Assessment 08)

A small, honest stand-in for a FHIR server so the exchange can be developed and tested offline with synthetic data.

Supports `Patient`, `Appointment`, `Encounter`, `Observation`: create (incl. `If-None-Exist` conditional create),
read, update, **conditional update** (`PUT /fhir/<Type>?identifier=system|value`, what MediCore uses so retries are
idempotent), search by `identifier`/`subject`/`patient`, `meta.versionId`/`lastUpdated`, `ETag`, `searchset`
Bundles, `OperationOutcome` errors for invalid resources. Seeds `syn-pat-1`, `syn-pat-2` (importable) and
`syn-bad-1` (fails validation).

Fault injection to rehearse incidents: header `X-Mock-Fail: 503`, or `POST /_mock/faults {"failureRate":1,"status":503,"delayMs":0}`;
`POST /_mock/reset`; `GET /_mock/stats`. (nginx blocks `/_mock/` in production-like deployments.)

**Not** a conformant FHIR server: no profiles, terminology validation, paging links or full search grammar.
To use a public test server instead set `FHIR_BASE_URL=https://hapi.fhir.org/baseR4` (anything sent there is public —
synthetic data only).

Run: `uvicorn app.main:app --port 8090` (`FHIR_MOCK_STORE=/data/store.json` to persist). Tests: `pytest`.
