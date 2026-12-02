# Secure hospital deployment (Assessment 14)

Both targets use HTTPS and keep the database off the public internet. The same images run in every environment.

## Environments (reproducible, no secrets committed)

| | test | staging | production |
| --- | --- | --- | --- |
| Settings | `config/environments/test.env.example` | `staging.env.example` | `production.env.example` |
| Secrets | throwaway CI values | `./secrets/*` on the staging host | `./secrets/*` on the production host (different values) |
| Data | rebuilt every run | synthetic | synthetic |
| On-screen MFA codes, demo account list | on | on | **off** |
| Deployed by | CI | `release.yml` on every tag | `deploy.yml`, manual, **approval required** |

## Option A — VM with Docker Compose (full control)

1. Ubuntu 24.04 VM. Firewall: 22 from the admin IP only, 80, 443. Nothing else.
2. DNS `A medicore.example.com → VM`. TLS: `certbot certonly --webroot -w infra/nginx/acme -d medicore.example.com`.
3. Secrets (mode 600, owned by root, never committed):
   ```bash
   mkdir -p secrets && chmod 700 secrets
   for s in jwt_access_secret service_token_secret postgres_password backup_key; do openssl rand -hex 32 > secrets/$s; done
   echo "postgres://medicore:$(cat secrets/postgres_password)@db:5432/medicore" > secrets/database_url
   echo "db:5432:*:medicore:$(cat secrets/postgres_password)" > secrets/pgpass && chmod 600 secrets/*
   cp config/environments/production.env.example config/environments/production.env   # DOMAIN, GHCR_OWNER, IMAGE_TAG
   ```
   Keep `backup_key` in a password manager too: without it no backup can be restored.
4. `docker compose --env-file config/environments/production.env -f docker-compose.yml -f docker-compose.prod.yml up -d`

What the production overlay enforces:

| Control | How |
| --- | --- |
| HTTPS only | nginx: 80 → 301 https, TLS 1.2/1.3, HSTS, CSP, X-Frame-Options, `Cache-Control: no-store` |
| Database private | `db`/`redis` only on the `data` network, `internal: true`, **no published ports** |
| Least-privilege infrastructure | only nginx publishes ports; containers non-root; API/worker/analytics/FHIR root filesystems read-only; memory limits; admin access to the DB only via `docker compose exec db psql` over SSH |
| Secret management | Docker secrets mounted at `/run/secrets`, read through `NAME_FILE`; nothing secret in env files or images |
| Not exposed | `/metrics` and `/_mock/` return 404 at nginx |
| Signed releases | images signed with cosign; `deploy.yml` verifies before rollout |

## Option B — Render (managed HTTPS)

`render.yaml`: web, API (runs jobs inline, migrates on start), analytics and the FHIR mock on the free plan, with
generated secrets and HTTPS on `*.onrender.com`. The workspace's single free Postgres (WorkSphere's, private network)
hosts a **separate `medicore` database** created on first start (`SHARED_PG_*` from `fromDatabase`, no copied
password). Free-plan limits: services sleep after 15 min; no Redis (`JOB_BACKEND=inline`); the free Postgres has no
managed backups — use `infra/backup/backup.sh` with the external URL.

## Backups, restore validation and audit retention

- `infra/backup/backup.sh`: `pg_dump -Fc | openssl aes-256-cbc -pbkdf2 -iter 200000` → atomic file + SHA-256;
  daily in the `backup` container (non-root, data network only, key from a Docker secret) and before every deploy.
  Retention `BACKUP_RETENTION_DAYS` (30 in production).
- `infra/backup/restore.sh`: verifies the checksum, decrypts, restores into a **new** database (live data untouched).
- `infra/backup/restore-drill.sh`: backup → proves the file is not plaintext and the wrong key fails → restore →
  compares patients, appointments, lab results, **audit events and access log** counts and invoice totals → checks the
  restored audit trail is still append-only → reports the time (RTO). Evidence: `evidence/runs/backup-restore-drill.txt`.
- Audit retention: `audit_events`, `record_access_log`, `consent_events`, `appointment_events` have no delete path
  (triggers); they are kept for the life of the database and in every backup for the backup retention period. To
  meet a longer legal retention, copy encrypted backups to object storage with an object-lock policy (documented
  limitation: not automated here).

## Monitoring

- `/health` (liveness) and `/ready` (DB + Redis) on the API; `/health` on analytics and the FHIR mock; Docker health
  checks restart unhealthy containers.
- Prometheus metrics at `/metrics` (internal only): `http_request_duration_seconds`, `jobs_processed_total`,
  `medicore_record_access_total{outcome,basis}`, `medicore_appointment_bookings_total{outcome}`,
  `medicore_fhir_exchanges_total{direction,outcome}`, `medicore_notification_delivery_seconds`.
- Suggested alerts: `/ready` failing 2 min; 5xx > 1 %; p95 > 1 s; **denied record access > 20/h or any actor ≥ 5 in
  1 h**; any break-glass use (review within 24 h); `failed_jobs` growing; notifications queued > 5 min
  (`/admin/notifications`); FHIR `failed` exchanges; backup log missing `backup_complete` for 26 h.
- External uptime check on `https://<domain>/login`. Logs: JSON on stdout, joined by `requestId`; no query strings,
  bodies or clinical text are logged.

## Incident contacts

See [operations/incident-response.md](operations/incident-response.md) (roles, contacts, severities, timelines).

## Evidence to capture after deploying

`curl -I https://<domain>/login` (HSTS), the certificate in the browser, `nmap -p 5432,6379 <host>` showing them
closed, a backup log line, the restore drill output. Local evidence is in `evidence/`.
