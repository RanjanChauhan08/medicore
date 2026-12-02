# Evidence

All runs use synthetic data. Times are UTC.

| File | What it shows | Assessment |
| --- | --- | --- |
| `test-runs/api-tests.txt` | 110 API tests (unit + integration against PostgreSQL with the real analytics service and FHIR mock), coverage table | 02, 03, 04, 07, 08, 12 |
| `test-runs/web-unit.txt` | 38 web tests (role screens, BFF, middleware), coverage | 01 |
| `test-runs/web-e2e.txt` | 11 Playwright tests on the full stack, desktop + mobile | 01, 07, 12 |
| `test-runs/python-tests.txt` | 26 pytest (analytics, FHIR mock), coverage, ruff, benchmark | 05, 06, 08 |
| `runs/capstone-run.txt`, `runs/capstone-result.json` | 20 parallel bookings → 1 stored; denied access logged; break-glass audited; consent-aware export; patient access log | capstone |
| `runs/incident-drills.txt`, `runs/incident-drill.json` | five incident simulations (unauthorised access, booking conflict, delayed notifications, dependency outage, wrong lab association) | 15 |
| `runs/db-outage-drill-before-fix.txt` / `db-outage-drill.txt` | database stopped under load: 500 before the fix, 503 + recovery after (INC-4) | 15 |
| `runs/backup-restore-drill.txt` | encrypted backup, wrong key refused, restore into a new DB, counts incl. audit/access logs match, restored audit still append-only | 14 |
| `runs/migrations.txt` | fresh apply, re-run applies nothing, idempotent seed, edited migration refused | 03, 10 |
| `runs/openapi-lint.txt` | Redocly lint of the generated OpenAPI document | 13 |
| `runs/postman-newman.txt` | the Postman collection run against a live API (93 requests, 171 assertions, 0 failures) | 13 |
| `runs/docker-compose.txt` | the full Docker Compose stack built and healthy on Windows (Docker Desktop) | 09 |
| `screenshots/00–16` | every role's main screens (captured by `tests/e2e/evidence.spec.ts`) | 01 |

Re-create: see the commands in the root README (`npm test`, `npm run test:e2e` with `EVIDENCE=1`, `npm run capstone`,
`npm run incident-drill`, `scripts/drills/db-outage.sh`, `infra/backup/restore-drill.sh`).
