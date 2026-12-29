# Autonomous CI/CD overview

Collections uses a risk-adaptive, fail-closed delivery pipeline:

```text
actual git diff → deterministic risk → required gates → one PR → quality-gate → gated merge → Cloudflare Workers Builds → /api/health verification
```

Deterministic rules are the floor: CSS-only presentation changes can use targeted tests, while API, dependency, authentication, authorization, CI/CD, and unknown changes receive progressively stronger gates. AI may raise risk but never lower it. See [risk classification](risk-classification.md) and [testing](testing.md).

The PR workflow has immutable action pins, `npm ci`, artifact reuse, timeouts, concurrency control, read-only permissions, and an always-running aggregator. Policy integrity detects drift. Independent QA for High/Critical PRs currently fails closed: an author-editable PR body cannot authenticate a separate reviewer. See [CI pipeline](ci-pipeline.md).

Muse owns orchestration, bounded self-healing, the resumable task ledger, and the final report. Cloudflare is the intended Production build/deploy owner. The current repository has no verified Cloudflare credentials, Worker/domain mapping, or Workers Builds activation, so deployment, verification, and rollback are not claimed as active. The repository is now public, but `main` is still unprotected and Auto-Merge is disabled; see [GitHub settings](github-settings.md).

## Required permissions and secrets

PR CI needs only repository contents read. Production setup needs a separately scoped Cloudflare credential and verified account/Worker identity. `PRODUCTION_URL` is a GitHub repository variable, not a secret; never place credentials in PR workflows or the task ledger.

## Troubleshooting

- Classifier error: investigate the actual diff; the quality gate must block.
- Unexpected skip/cancel/timeout: inspect the job graph; do not mark it passed.
- CI failure: collect logs, fix the root cause on the same PR, and respect the five-round limit.
- Production failure: verify bounded health checks first; rollback only when every guard is true.
- Missing GitHub/Cloudflare capability: report the blocker and do not bypass it.
