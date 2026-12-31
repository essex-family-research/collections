# CI pipeline

`.github/workflows/ci.yml` is the single pull-request quality workflow. It has no workflow-level path filters, so every PR creates the `quality-gate` check. It runs on `pull_request` (branches: main), on `pull_request_review` (submitted/dismissed — a QA approval or its dismissal re-runs the gate; `edited` was dropped so body edits do not re-trigger CI; review events are guarded at job level to PRs targeting main), plus `workflow_dispatch` and `workflow_call`. Note: workflows started with a workflow's own `GITHUB_TOKEN` cannot trigger further runs (except `workflow_dispatch`/`repository_dispatch`); reviews submitted with a GitHub App token do trigger runs. Completed `CI` runs trigger `auto-merge.yml` via `workflow_run` (not `check_suite` — GitHub suppresses `check_suite` triggers for suites created by GitHub Actions).

## Flow

1. `classify` checks out the complete diff and computes deterministic risk and gates.
2. `install`, dependency, security, typecheck, unit, OpenSpec, build, bundle, E2E, visual, integration, security-review, independent-QA, and rollback-readiness jobs run according to the classifier floor.
3. `build` uploads the production output once. E2E and Cloudflare bundle validation download that exact artifact.
4. `quality-gate` runs with `always()` and aggregates the complete `needs` graph.

The aggregator distinguishes Passed, Failed, Not Required, Skipped Unexpectedly, Cancelled, Timed Out, and Blocked. Unexpected skips, classifier failures, missing mandatory gates, and aggregator errors fail closed. `continue-on-error` is not used for required gates.

Actions are pinned to immutable commit SHAs. PR CI has read-only repository permissions and never deploys Production or receives Production credentials.

As checked on 2026-12-31, `main` has no active branch protection or ruleset and native GitHub Auto-Merge is disabled. The custom `workflow_run` merger verifies the exact-head `quality-gate` check for eligible PRs. Independent QA is required only when a PR changes delivery-policy files; High and Critical application changes rely on their selected test gates. Delivery-policy PRs remain on the guarded manual merge path. See [GitHub settings](github-settings.md).
