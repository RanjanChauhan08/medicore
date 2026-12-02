# Assessment 10 — Git and clinical change review

**Objective:** Protected branches, peer reviews, migration reviews, issue tracking and explicit review for changes affecting access control or clinical data structures.

## Implementation

- .github/CODEOWNERS, pull_request_template.md, ISSUE_TEMPLATE/
- .github/workflows/clinical-review.yml, commitlint.yml
- docs/git-workflow.md, docs/github-ruleset.json

## Design decisions

- Sensitive paths need an approval of the latest commit from someone other than the author (workflow gate) plus code-owner review; migration review in CI (immutable released migrations) and in the PR template.

## Setup and usage

```
git log --graph --oneline --decorate; open a PR touching lib/access.ts to see the gate
```

## Tests

- CI 'migrations' job
- clinical-review.yml

## Evidence

- git history (tags v1.0.0, v1.0.1, hotfix branch)
- docs/operations/postmortems/2026-12-02-dst-gap-hid-slots.md

## Completed vs mocked

See [limitations](../limitations.md). Everything listed above is implemented and tested; integrations are sandboxes where noted.
