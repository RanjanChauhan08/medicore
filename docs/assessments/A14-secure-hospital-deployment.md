# Assessment 14 — Secure hospital deployment

**Objective:** HTTPS, least-privilege infrastructure access, secret management, backups, restore validation, audit retention, monitoring and documented incident contacts.

## Implementation

- docker-compose.prod.yml, infra/nginx/nginx.conf, infra/backup/*
- render.yaml
- docs/deployment.md, docs/operations/incident-response.md

## Design decisions

- TLS + HSTS at nginx, private data network, Docker secrets, non-root read-only containers, encrypted backups with a restore drill that also verifies the audit trail survives and stays append-only, metrics and alert rules, incident contacts.

## Setup and usage

```
See docs/deployment.md (VM or Render)
```

## Tests

- infra/backup/restore-drill.sh

## Evidence

- evidence/runs/backup-restore-drill.txt
- live URL in README once deployed

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
