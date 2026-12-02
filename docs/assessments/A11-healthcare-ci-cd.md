# Assessment 11 — Healthcare CI/CD

**Objective:** Automate tests, static analysis, dependency scanning, container builds, staging deployment, migration checks and approval-controlled releases.

## Implementation

- `.github/workflows/{ci,release,deploy}.yml`
- `.github/dependabot.yml`
- `docs/ci-cd.md`

## Design decisions

- CI: lint/types/tests/coverage for API, web and both Python services, OpenAPI drift, migrations, contract, e2e, security scans, image builds.
- Release: signed images (cosign) with SBOM/provenance → staging. Production: approval, signature verification, backup, migrate, health gate, automatic rollback, smoke test.

## Setup and usage

```
Push a tag vX.Y.Z; run 'Deploy' manually for production
```

## Tests

- all suites run in CI

## Evidence

- GitHub Actions runs for the pushed commits
- evidence/test-runs/

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
