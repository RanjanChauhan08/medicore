# Assessment 09 — Docker healthcare environment

**Objective:** Containerize UI, API, analytics, database and workers; database private, non-root containers, health checks, persistent volumes, safe configuration.

## Implementation

- apps/{api,web}/Dockerfile, services/{analytics,fhir-mock}/Dockerfile
- docker-compose.yml, docker-compose.prod.yml, .env.example, config/environments/*
- infra/nginx, infra/backup

## Design decisions

- One API image for API, worker, migrate and seed; all images non-root with HEALTHCHECKs; named volumes for Postgres, Redis and the FHIR store.
- Local: DB/Redis ports bound to 127.0.0.1 only. Production overlay: data network internal, no DB/Redis ports, Docker secrets, read-only root filesystems, memory limits, TLS nginx, encrypted backups.

## Setup and usage

```
cp .env.example .env && docker compose up --build -d
```

## Tests

- CI job 'images' (build, Trivy scan, non-root check, compose config for dev and prod)

## Evidence

- evidence/runs/docker-compose.txt
- evidence/screenshots

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
