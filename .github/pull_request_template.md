## What and why

<!-- One or two sentences. Link the issue: Closes #123 -->

## Type

- [ ] feat  - [ ] fix  - [ ] hotfix  - [ ] refactor  - [ ] docs/chore

## Access-control and clinical-data impact (explicit review)

- [ ] This change does **not** touch who can see patient data, consent checks, the audit/access logs, or clinical data structures
- [ ] It does. I have:
  - [ ] listed the roles/relationships whose access changes and why (least privilege)
  - [ ] added/updated tests in `apps/api/tests/api/privacy.test.ts` for the allowed AND the refused case (incl. cross-patient access)
  - [ ] confirmed every new read of patient data goes through `requirePatientAccess` (so it is logged)
  - [ ] confirmed no clinical text is written to logs or the audit trail
  - [ ] requested the second (privacy/clinical-safety) reviewer — the `clinical-review` label is added automatically

## Migration review (only if `apps/api/src/db/migrations/` changed)

- [ ] New file; existing migrations are never edited (CI and the runner reject changed checksums)
- [ ] Additive and backwards compatible: the previous release still runs against the new schema
- [ ] Constraints keep clinical integrity (FKs incl. `(id, patient_id)` pairs, CHECKs, exclusion constraints)
- [ ] Locks considered (no long `ACCESS EXCLUSIVE` on big tables; `CREATE INDEX CONCURRENTLY` where needed)
- [ ] Rollback plan written below

## How to test

## Checklist

- [ ] Tests: success path, invalid input, permission/boundary case, failure path
- [ ] `npm run lint`, `npm run typecheck`, `npm test` (api, web) and `pytest` pass locally
- [ ] API changed → `npm run openapi` (generated spec) and `python scripts/openapi_to_postman.py`
- [ ] Synthetic data only; no secrets or real personal/medical data
- [ ] Commit messages follow Conventional Commits
