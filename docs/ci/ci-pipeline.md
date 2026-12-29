# CI pipeline

`.github/workflows/ci.yml` is the single pull-request quality workflow. It has no workflow-level path filters, so every PR creates the `quality-gate` check. It also supports `workflow_dispatch` and `workflow_call`.

## Flow

1. `classify` checks out the complete diff and computes deterministic risk and gates.
2. `install`, dependency, security, typecheck, unit, OpenSpec, build, bundle, E2E, visual, integration, security-review, independent-QA, and rollback-readiness jobs run according to the classifier floor.
3. `build` uploads the production output once. E2E and Cloudflare bundle validation download that exact artifact.
4. `quality-gate` runs with `always()` and aggregates the complete `needs` graph.

The aggregator distinguishes Passed, Failed, Not Required, Skipped Unexpectedly, Cancelled, Timed Out, and Blocked. Unexpected skips, classifier failures, missing mandatory gates, and aggregator errors fail closed. `continue-on-error` is not used for required gates.

Actions are pinned to immutable commit SHAs. PR CI has read-only repository permissions and never deploys Production or receives Production credentials.

The required-check contract is currently checked by the Muse merge guard only, not server-enforced: server enforcement is configured in GitHub settings (see below), not by this workflow. High/Critical PR independent QA requires an authenticated GitHub APPROVED review on the exact head commit by a reviewer distinct from the PR author; the PR-body attestation section documents the review but is never trusted on its own, and missing review evidence fails closed. See [GitHub settings](github-settings.md).
