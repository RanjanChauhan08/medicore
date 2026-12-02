# ADR 0008 — OpenAPI generated from code

Status: accepted

## Context and decision

Hand-written specs drift. scripts/build-openapi.ts reads routes from the route files and request schemas from the Zod schemas, merges a documentation table, and fails on undocumented or stale routes; CI checks the file is current.

## Consequences

Response schemas are generic envelopes (documented by example), not fully typed.
