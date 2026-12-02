# Healthcare interoperability (Assessment 08)

**What is real and what is mocked:** the FHIR exchange code is real HTTP against a FHIR R4 REST API. By default the
server is the **local FHIR mock** in `services/fhir-mock` (documented as a mock; not a conformant FHIR server).
`FHIR_BASE_URL` can point at a public test server such as `https://hapi.fhir.org/baseR4` — synthetic data only,
everything sent there is public. Email goes to Mailpit (a local SMTP sandbox) or is logged; SMS is a logged sandbox.
No real patient is ever contacted.

## Resources

| MediCore | FHIR R4 | Notes |
| --- | --- | --- |
| patients | Patient | identifiers `urn:medicore:mrn`, `urn:medicore:id`; name, gender, birthDate, telecom, address, language |
| appointments | Appointment | status map (booked, checked-in, arrived, fulfilled, cancelled, noshow), start/end, participants |
| encounters | Encounter | class AMB, status, period, reasonCode (chief complaint), appointment reference |
| verified lab results | Observation | LOINC code, valueQuantity (UCUM), referenceRange, interpretation (N/L/H/LL/HH), status final |

Every resource carries the HL7 security label `HTEST` ("test health data") and a `synthetic` tag.

## Endpoints

- `GET /api/v1/fhir/metadata`, `GET /fhir/Patient/{id}`, `GET /fhir/Patient/{id}/$everything` — read-only facade,
  record-level access, `$everything` needs data-sharing consent.
- `POST /fhir/exports {patientId, force?}` (doctor) → job: consent re-checked → Patient, Appointments, Encounters,
  Observations pushed with **conditional updates** (`PUT /Patient?identifier=urn:medicore:id|<uuid>`), references
  rewritten to the server's ids, unchanged resources skipped by content hash (`fhir_links`), `force` re-sends all.
- `POST /fhir/imports {remotePatientId}` (reception) → job: `GET Patient/{id}`, validated (`fromFhirPatient` lists
  every problem), upserted by source URL (re-import updates the same MRN).
- `GET /fhir/exchanges` — status, counts and errors of recent exchanges.

## Reliability

Hard timeout (`FHIR_TIMEOUT_MS`), bounded retries with jitter for idempotent calls only; 4xx (validation) failures
are not retried; 5xx/timeouts retried by the job (5 attempts, exponential back-off) and then recorded as `failed`
with a failed job to retry from the admin screen. Consent revoked before the job runs → `blocked`. Tested in
`apps/api/tests/api/fhir.test.ts` against the running mock, including an injected outage.
