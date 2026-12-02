# ADR 0005 — Transactional outbox and idempotent jobs

Status: accepted

## Context and decision

Notifications, waiting-list offers and FHIR jobs are written to outbox_events in the same transaction as the change and processed afterwards by BullMQ or the inline runner. Every processor is idempotent (dedupe keys, status checks, conditional updates).

## Consequences

Eventual delivery (seconds); a failed job is visible and retryable instead of lost.
