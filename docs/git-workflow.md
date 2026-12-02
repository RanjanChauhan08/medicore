# Git and clinical change review (Assessment 10)

## Branches and protection (`main`)

GitHub → Settings → Branches → rule for `main` (or the ruleset in `docs/github-ruleset.json`):
require a pull request; **1 approval, and 2 for changes to access control or clinical data structures**; review
from code owners; dismiss stale approvals on new commits; required checks: `CI / api`, `web`, `python`,
`migrations`, `contract`, `e2e`, `security`, `images`, `Commitlint`, **`Clinical change review`**; linear history;
no force pushes or deletion; include administrators. Short-lived branches `feat/…`, `fix/…`, `docs/…`;
`hotfix/…` from a release tag.

## Issue tracking

Templates in `.github/ISSUE_TEMPLATE`: bug, feature, **clinical / access-control change** (roles affected, data
affected, risk if wrong, allowed + refused tests, privacy reviewer) and **incident**. PRs link issues
(`Closes #…`). Labels: `clinical-review` (added automatically), `incident`, `bug`, `enhancement`.

## Explicit review for access control and clinical data structures

1. `CODEOWNERS` routes `lib/permissions.ts`, `lib/access.ts`, `lib/consent.ts`, `middleware/auth.ts`, the auth,
   clinical, appointments and FHIR modules, all migrations and the web auth code to the owners.
2. The PR template has an **access-control and clinical-data impact** section (roles changed, allowed **and**
   refused tests, access logging, no clinical text in logs).
3. `.github/workflows/clinical-review.yml` detects those paths, labels the PR `clinical-review`, posts the reviewer
   checklist and **fails until someone other than the author approves the latest commit**.

## Migration review

Migrations are append-only: the runner refuses an applied migration whose checksum changed, and the CI
`migrations` job (a) applies all migrations to an empty database, (b) runs them again and fails if anything is
applied twice, (c) seeds, and (d) on pull requests fails if any existing migration file was edited or deleted.
The PR template's migration checklist covers additivity (the previous release must run on the new schema because
deploys migrate before switching images), integrity constraints, locks and a rollback plan.

## Commits and releases

Conventional Commits enforced by `commitlint.yml` with scopes `api, web, analytics, fhir, auth, privacy,
scheduling, clinical, labs, billing, db, deploy, ci, docs, deps, infra, release`. Releases are annotated tags
`vMAJOR.MINOR.PATCH`; a tag runs `release.yml` (signed images, GitHub release, staging deploy).

## Safe hotfix workflow (in this history)

```bash
git switch -c hotfix/dst-gap-slots v1.0.0          # from the released tag, not from main
# fix + regression test (tests/unit/pure.test.ts › skips local times that do not exist on the spring-forward day)
git commit -m "fix(scheduling): start working blocks after a daylight-saving gap instead of dropping them"
git switch main && git merge --no-ff hotfix/dst-gap-slots
git tag -a v1.0.1 -m "v1.0.1: hotfix DST gap in availability"
# release.yml builds/signs v1.0.1 → staging; production via deploy.yml (approval); rollback = deploy v1.0.0
```

Post-mortem: `docs/operations/postmortems/2026-12-02-dst-gap-hid-slots.md`.
