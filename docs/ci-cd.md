# CI/CD (Assessment 11)

| Workflow | Trigger | What |
| --- | --- | --- |
| `ci.yml` | every push / PR | **api**: lint, format, types, OpenAPI drift check, tests with coverage (real Postgres + Redis + Python services), build · **web**: lint, format, types, tests with coverage · **python** (matrix analytics, fhir-mock): ruff, pytest + coverage, benchmark · **migrations**: fresh apply, re-run no-op, seed, released migrations immutable · **contract**: Redocly lint + Postman collection up to date · **e2e**: Playwright on the full stack · **security**: gitleaks (full history), npm audit (high+), pip-audit, Trivy filesystem/config scan · **images**: build all four images, Trivy image scan, non-root check, compose files valid (dev and prod) |
| `clinical-review.yml` | PRs, reviews | explicit review gate for access-control/clinical changes |
| `commitlint.yml` | PRs | Conventional Commits |
| `release.yml` | tag `v*.*.*` | build + push versioned images to GHCR with SBOM and provenance, **cosign keyless signing**, GitHub release, deploy to **staging** |
| `deploy.yml` | called by release (staging) / manual (production) | verify signatures → **production waits for the GitHub environment's required reviewers** → backup → migrate → roll out → `/ready` health gate → automatic rollback to the previous tag on failure → HTTPS/HSTS smoke test |

Static analysis: ESLint (typescript-eslint, Next.js rules), `tsc --strict`, Ruff, Trivy misconfiguration scan,
gitleaks. Dependency scanning: npm audit, pip-audit, Dependabot (`.github/dependabot.yml`), Trivy image scan.

Reproducible configuration across environments without committed secrets: `config/environments/{test,staging,production}.env.example`
(non-secret settings), secrets from CI secrets / Docker secrets files / Render `generateValue`; the same images run
everywhere, only configuration differs. Migration checks run in CI and again in `deploy.yml` (`migrate` runs before
the new images start; a failed health check rolls back the image, and migrations are additive so the previous
version keeps working).

Evidence: `evidence/test-runs/` (local runs of every suite) and the GitHub Actions run for the pushed commit.
