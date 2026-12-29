# Autonomous CI/CD overview

Collections uses a risk-adaptive, fail-closed delivery pipeline:

```text
actual git diff → deterministic risk → required gates → one PR → quality-gate → check_suite auto-merge → Cloudflare Workers Builds → /api/health verification
```

Deterministic rules are the floor: CSS-only presentation changes can use targeted tests, while API, dependency, authentication, authorization, CI/CD, and unknown changes receive progressively stronger gates. AI may raise risk but never lower it. See [risk classification](risk-classification.md) and [testing](testing.md).

The PR workflow has immutable action pins, `npm ci`, artifact reuse, timeouts, concurrency control, read-only permissions (plus `pull-requests: read` for the independent-QA job), and an always-running aggregator. Policy integrity detects drift. Independent QA for High/Critical PRs passes only via an authenticated GitHub APPROVED review on the exact head commit by a reviewer in the `TRUSTED_QA_REVIEWERS` allowlist and distinct from the author (one documented interim self-approval exception for the QA bot); the author-editable PR body is only a record. CI reruns on submitted/edited/dismissed `pull_request_review` events so approvals and dismissals re-evaluate the gate. See [CI pipeline](ci-pipeline.md).

Automatic merge runs through a `check_suite` workflow (`auto-merge.yml`, default-branch code only) that squash-merges exact green heads from trusted same-repository authors after re-verifying every guard fail-closed — including a **delivery-policy block**: PRs touching `.github/**`, `scripts/ci/**`, `openspec/config.yaml`, `cloudflare.config.{ts,js,mjs}`, `astro.config.*`, or `wrangler*.{toml,json,jsonc}` are never auto-merged, even all-green (evidence is the API-fetched changed-file list including `previous_filename`, so renaming a policy file away also blocks; fail-closed above 300 files or on fetch failure), `mergeable` must be strictly `true`, reviews are read across all pages under a fail-closed cap, and all evidence is re-fetched immediately before the merge call. External/fork PRs are never auto-merged. Native GitHub auto-merge stays disabled (`allow_auto_merge=false`); no protection or bypass list was changed. See [GitHub settings](github-settings.md).

Muse owns orchestration, bounded self-healing, the resumable task ledger, and the final report. Cloudflare is the intended Production build/deploy owner. The Production Worker, Workers Builds connection, and `PRODUCTION_URL` do not exist yet (verified: Worker missing, Builds API 403), so deployment, live verification, and live rollback are **blocked on owner setup** and not claimed as active; rollback keeps a fail-closed `--dry-run` default with a guarded, unit-verified `--execute` path. See [cloudflare deployment](cloudflare-deployment.md), [autonomous workflow](autonomous-workflow.md) (implemented/verified/unverified table), and [rollback](rollback.md).

## Required permissions and secrets

PR CI needs only repository contents read (independent QA additionally needs `pull-requests: read`). The auto-merge workflow needs `contents: write`, `pull-requests: write`, `checks: read`, and `actions: write` (production-verify dispatch only). Production setup needs a separately scoped Cloudflare credential and verified account/Worker identity. `PRODUCTION_URL` is a GitHub repository variable, not a secret; never place credentials in PR workflows or the task ledger.

## Troubleshooting

- Classifier error: investigate the actual diff; the quality gate must block.
- Unexpected skip/cancel/timeout: inspect the job graph; do not mark it passed.
- CI failure: collect logs, fix the root cause on the same PR, and respect the five-round limit.
- Auto-merge did not run: `check_suite` workflows only exist on the default branch; confirm the workflow file has landed on `main` and the suite conclusion was success.
- Production failure: verify bounded health checks first; rollback only when every guard is true.
- Missing GitHub/Cloudflare capability: report the blocker and do not bypass it.
