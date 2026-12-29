# Autonomous workflow

A normal task follows one feature branch and one Pull Request:

`task → classify → implement → local gates → PR → CI (incl. review-triggered reruns) → repair if needed → check_suite auto-merge → Cloudflare Workers Builds → deployment verification → report`.

The chain in detail:

1. `classify` derives risk + gates from the actual diff.
2. CI runs only the required gates and `quality-gate` aggregates them
   fail-closed. CI also reruns on submitted/edited/dismissed
   `pull_request_review` events, so a QA approval or its dismissal re-evaluates
   the independent QA gate against the current head.
3. When a check suite completes successfully,
   `.github/workflows/auto-merge.yml` (default-branch workflow, never PR code)
   runs `scripts/ci/auto-merge.mjs`, which squash-merges only when every
   fail-closed guard passes: same-repository head, trusted author, non-draft,
   base `main`, clean mergeable state (`mergeable_state=clean` **and**
   `mergeable` strictly `true` — `null`, `false`, or absent all block), **no
   delivery-policy file in the changed-file evidence** (which includes each
   file's `previous_filename`, so *renaming* a policy file away also blocks;
   Critical pipeline changes such as `.github/**` and `scripts/ci/**` are
   never auto-merged — the bootstrap PR #1 merge is the owner-authorized
   manual exception), trusted `quality-gate` success on the exact head SHA,
   and an authenticated QA approval on that exact SHA by a
   `TRUSTED_QA_REVIEWERS` reviewer when the matrix required independent QA
   (reviews read across **all pages**, bounded by a fail-closed cap).
   Immediately before the merge call the PR, check-runs, reviews, and files
   are re-fetched and re-decided; a moved head, a `mergeable` value other
   than `true`, or any drift skips. External/fork PRs never auto-merge.
4. After merge, Cloudflare Workers Builds deploys `main` (once the one-time
   owner setup in [cloudflare-deployment](cloudflare-deployment.md) is done)
   and `production-verify` checks `/api/health` (commit identity) plus a
   homepage smoke check with bounded retries.
5. Recovery uses the guarded rollback path: `--dry-run` plans, `--execute`
   mutates only with credentials, explicit inputs, verified deployments
   ordering, and passing decision-engine guards.

The task ledger records the task ID, OpenSpec change, branch, risk, selected
matrix, local results, PR URL, CI attempts, failure reasons, repair rounds,
commit SHA, merge/deployment/verification/rollback status, blockers, and
timestamps. It is stored at `.muse/task-ledger.json` (gitignored) and is safe
to resume after an agent restart.

The agent must inspect the final diff, scan for secrets, run the classifier
from the actual diff, and run all required local gates before opening the PR.
It never direct-pushes main, force-pushes, bypasses checks, or treats
unavailable infrastructure as success.

## Implementation status

| Capability | State | Evidence |
| --- | --- | --- |
| Risk classifier + adaptive gates | **implemented & verified** | `tests/unit/classify-risk.test.mjs`, `tests/unit/risk-engine.test.mjs` |
| `quality-gate` fail-closed aggregator | **implemented & verified** | `tests/unit/aggregate-quality-gate.test.mjs` |
| Policy integrity manifest | **implemented & verified** | `tests/unit/policy-integrity.test.mjs` |
| Independent QA (authenticated review on exact SHA, trusted-reviewer allowlist) | **implemented & verified** | `tests/unit/independent-qa.test.mjs` — allowlist + interim self-approval exception unit-tested; review evidence is fetched across all pages via `fetchReviewEvidence` (pagination + HTTP-error + cap-exceeded unit-tested with injected fetch); live review event not yet observed |
| Task ledger, wait/collect, merge guards | **implemented & verified** | `tests/unit/task-ledger.test.mjs`, `wait-for-checks`, `collect-failure`, `merge-pr` tests |
| Review-triggered CI rerun (`pull_request_review`) | **implemented** | `ci.yml` trigger + classify/quality-gate guards — verified by YAML parse and unit tests, **not** yet observed on a live review event |
| `check_suite` auto-merge (`auto-merge.yml` + `auto-merge.mjs`) incl. delivery-policy block (incl. rename-away `previous_filename` evidence), QA allowlist, all-page review reads, `mergeable===true` guard, evidence helpers | **implemented & unit-verified; live-unverified** | `tests/unit/auto-merge.test.mjs` covers the pure `evaluateAutoMerge` guards plus `fetchPullRequestFiles` (pagination, previous_filename, >300 fail-closed), `gatherEvidence` (head-moved, fetch failure, review pagination), and the production-verify dispatch payload with injected fetch; the end-to-end `main()` merge flow and a live `check_suite` merge are **not** covered — the workflow activates only after it lands on `main`, and no live merge has been observed yet. Check-run attachment empirically verified (PR #1 head `a1e1fc2`, 32 check-runs incl `quality-gate`) |
| Rollback `--execute` guards (ordering + target evidence + test-mode guard + post-rollback health poll) | **implemented & unit-verified; live-unverified** | `tests/unit/rollback-execute.test.mjs`; Cloudflare deployments API shape is documented as unverified, default stays `--dry-run` |
| Production deployment (Workers Builds) | **blocked (owner setup)** | Worker `collections` missing; Builds API 403 — see [cloudflare-deployment](cloudflare-deployment.md) |
| `PRODUCTION_URL` + live verification | **blocked (owner setup)** | `production-verify` fails closed with an explicit blocker until the variable and Worker exist |
| Native GitHub auto-merge | **unavailable (owner toggle)** | `allow_auto_merge=false`; see [github-settings](github-settings.md) |
