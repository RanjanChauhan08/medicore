# Contributing

1. Pick or open an issue (templates: bug, feature, **clinical / access-control change**, incident).
2. Branch from `main`: `feat/<topic>`, `fix/<topic>`; hotfixes from the release tag (`docs/git-workflow.md`).
3. Commit with Conventional Commits and a scope from `.commitlintrc.json`, e.g. `feat(scheduling): …`, `fix(privacy): …`.
4. Before pushing: `npm run lint && npm run typecheck && npm test` in `apps/api` and `apps/web`; `ruff check . && pytest` in `services/analytics` and `services/fhir-mock`.
5. Database changes: a **new** migration file; never edit an applied one (the runner and CI reject it).
6. API changes: `npm run openapi` in `apps/api` (the spec is generated from the code) and `python scripts/openapi_to_postman.py`.
7. Changes to access control, consent, the audit/access logs or clinical data structures need the explicit review in the PR template; the `Clinical change review` check blocks merging until someone other than the author approves.
8. Only synthetic data. Never commit secrets or real personal or medical data.
