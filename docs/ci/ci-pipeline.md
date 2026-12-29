# CI pipeline

`.github/workflows/ci.yml` is the single pull-request quality workflow. It has no workflow-level path filters, so every PR creates the `quality-gate` check. It runs on `pull_request` (branches: main), on `pull_request_review` (submitted/dismissed — a QA approval or its dismissal re-runs the gate; `edited` was dropped so body edits do not re-trigger CI; review events are guarded at job level to PRs targeting main), plus `workflow_dispatch` and `workflow_call`. Note: workflows started with a workflow's own `GITHUB_TOKEN` cannot trigger further runs (except `workflow_dispatch`/`repository_dispatch`); reviews submitted with a GitHub App token do trigger runs. Completed `CI` runs trigger `auto-merge.yml` via `workflow_run` (not `check_suite` — GitHub suppresses `check_suite` triggers for suites created by GitHub Actions).

## Flow

1. `classify` checks out the complete diff and computes deterministic risk and gates.
2. `install`, dependency, security, typecheck, unit, OpenSpec, build, bundle, E2E, visual, integration, security-review, independent-QA, and rollback-readiness jobs run according to the classifier floor.
3. `build` uploads the production output once. E2E and Cloudflare bundle validation download that exact artifact.
4. `quality-gate` runs with `always()` and aggregates the complete `needs` graph.

The aggregator distinguishes Passed, Failed, Not Required, Skipped Unexpectedly, Cancelled, Timed Out, and Blocked. Unexpected skips, classifier failures, missing mandatory gates, and aggregator errors fail closed. `continue-on-error` is not used for required gates.

Actions are pinned to immutable commit SHAs. PR CI has read-only repository permissions and never deploys Production or receives Production credentials.

The required-check contract is enforced server-side by the active `Protect Main Branch` ruleset (required `quality-gate` check, strict up-to-date, squash-only, no bypass actors — see [GitHub settings](github-settings.md)), with the Muse merge guard as an additional client-side diagnostic; this workflow only produces the check, it does not enforce it. High/Critical PR independent QA requires an authenticated GitHub APPROVED review on the exact head commit by a reviewer in the `TRUSTED_QA_REVIEWERS` allowlist (`michael-ai-agent[bot]`, `Keepgoing-30`, `michael-ai-qa[bot]`) and distinct from the PR author — self-approval is blocked unconditionally, with no interim exception (the former `- QA-Session: independent` exception was removed once the second QA identity `michael-ai-qa[bot]` was registered); the PR-body attestation section documents the review but is never trusted on its own, approvers outside the allowlist never count, and missing review evidence fails closed. See [GitHub settings](github-settings.md).
