# ADR 0004 — Composite foreign keys against wrong-patient data

Status: accepted

## Context and decision

Clinical child rows carry patient_id and reference (parent_id, patient_id), so the database rejects a diagnosis, prescription, order or result whose patient differs from its parent's. Combined with accession+MRN matching for results.

## Consequences

Slight redundancy (patient_id stored on child rows) in exchange for a hard integrity guarantee and simpler access checks.
