# Collections CI/CD

Pull requests run deterministic change detection, affected checks, and one automated result check. The stable check is `CI / tests-passed`. Risk classification selects test scope; it does not request human or AI approval.

```text
full PR diff → deterministic impact matrix → relevant tests → CI / tests-passed → merge when repository protection allows → Cloudflare Workers Builds → production health verification
```

CSS-only diffs run install/build and targeted visual checks, with no database integration. Documentation-only diffs run no application build or tests. Frontend logic runs typecheck, affected unit tests, targeted E2E, and build. Backend changes add integration and security checks. Database/schema changes select database and affected application checks. Dependency changes add lockfile integrity and audit. Unknown or CI policy changes expand to the full relevant suite.

`PASS` means a test executed successfully. `NOT REQUIRED` means the complete diff has no affected test. Required failures, unexpected skips, cancellations, missing results, and missing required configuration block `tests-passed`. `scripts/ci/aggregate-test-results.mjs` implements the fail-closed result.

Repository settings were verified on 2027-01-01: Native Auto-Merge and squash merging are enabled, merged branches are deleted automatically, and protected `main` requires the strict `CI / tests-passed` check with zero approval reviews. Force pushes and branch deletion are disabled and admins are subject to protection. Native Auto-Merge has merged PRs #21, #20, #22, and #23. The custom direct-merger was replaced with a small workflow that only enrolls trusted, same-repository, exact-head application PRs in Native Auto-Merge. External/fork PRs and delivery-policy changes are not automatically enrolled.

Production remains on Cloudflare Workers Builds. GitHub Actions do not deploy Production. Production health verification and rollback guards remain separate from PR CI. A green CI run is not a deployment claim.

## Local validation

Run the checks selected by the full diff. Before proposing delivery-policy changes, run unit tests, typecheck, OpenSpec strict validation, production build, Cloudflare bundle validation, and applicable browser/integration checks. Report database integration as blocked if it is required and lacks a disposable non-production database; a skipped database test is not a pass.

## Failure handling

Read the failed job logs, repair the cause on the same PR branch, and rerun the affected checks. Do not hide a failure, delete an assertion, or claim a skipped required test passed.
