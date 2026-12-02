# ADR 0006 — Local FHIR mock with conditional updates

Status: accepted

## Context and decision

Public FHIR test servers are shared, public and unreliable for automated tests. A small local FHIR R4 mock supports the interactions MediCore uses plus fault injection; the client works unchanged against a real server via FHIR_BASE_URL. Exports use conditional updates keyed on MediCore identifiers so retries never duplicate.

## Consequences

The mock is not conformant (no profiles/terminology); clearly labelled as a mock.
