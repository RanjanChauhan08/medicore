# ADR 0003 — Wall-clock schedules in IANA zones

Status: accepted

## Context and decision

Storing working hours as UTC breaks twice a year. Hours are stored as local times plus the provider's IANA zone; slots are generated per local date with luxon and returned as UTC instants plus local labels; the API only accepts instants with offsets.

## Consequences

DST gaps/overlaps need explicit handling (documented and unit-tested).
