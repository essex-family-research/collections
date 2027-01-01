# CI pipeline

`.github/workflows/ci.yml` runs on every PR to `main`, manual dispatch, and the scheduled reusable full-suite workflow. It has no path filters. `classify` inspects the complete base-to-head diff, including renames and deleted files. A failed or unavailable classifier blocks the result.

## Test selection

- CSS-only: install, build, targeted visual smoke; no database integration.
- Documentation-only: no application build, unit, E2E, integration, or database test.
- Frontend: typecheck, relevant unit tests, targeted E2E, build; component/style changes add visual checks.
- Backend/API: typecheck, unit, integration, affected E2E, build and bundle checks.
- Database/schema: database and integration checks plus affected application checks. If required configuration is missing, report BLOCKED; never treat a skipped database test as passed.
- Dependencies: install/lockfile integrity, audit, affected tests and build.
- CI/CD or unknown impact: full relevant automated suite.

The `tests-passed` job aggregates the classifier and all jobs with `always()`. Required successful jobs are `PASS`; unrelated jobs are `NOT REQUIRED`. Required failures, unexpected skips, cancellations, missing results, and classifier failures block the check. Actions use immutable SHA pins, permissions are least-privilege, and PR CI has no Production credentials or deploy step.

The live repository currently reports `allow_auto_merge: false`; the rulesets endpoint showed no active ruleset and the available GitHub connection could not verify branch protection. `CI / tests-passed` still needs to be configured as the required check before the custom `workflow_run` merger can be removed. See [GitHub settings](github-settings.md).
