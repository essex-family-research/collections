# Autonomous workflow

A normal task follows one feature branch and one Pull Request:

`task → classify → implement → local gates → PR → CI (incl. review-triggered reruns) → repair if needed → workflow_run auto-merge (completed CI) → Cloudflare Workers Builds → deployment verification → report`.

The chain in detail:

1. `classify` derives risk + gates from the actual diff.
2. CI runs only the required gates and `quality-gate` aggregates them
   fail-closed. CI also reruns on submitted/dismissed
   `pull_request_review` events (`edited` was dropped — body edits must not
   re-trigger CI), so a QA approval or its dismissal re-evaluates
   the independent QA gate against the current head.
3. When a `CI` workflow_run completes successfully,
   `.github/workflows/auto-merge.yml` (default-branch workflow, never PR code
   — GitHub does not fire `check_suite` triggers for suites created by GitHub
   Actions, so `workflow_run` is the only trigger that fires on our own CI)
   runs `scripts/ci/auto-merge.mjs`, which first validates the triggering
   payload fail-closed (conclusion `success`, event
   `pull_request`/`pull_request_review`, path `.github/workflows/ci.yml`,
   `head_sha` present, `head_repository.id` equal to `repository.id` — fork
   runs are blocked before any API read), resolves candidate PRs from
   `workflow_run.pull_requests` with an open-PR head-SHA lookup fallback, and
   squash-merges only when every
   fail-closed guard passes: same-repository head, trusted author, non-draft,
   base `main`, clean mergeable state (`mergeable_state=clean` **and**
   `mergeable` strictly `true` — `null`, `false`, or absent all block), **no
   delivery-policy file in the changed-file evidence** (which includes each
   file's `previous_filename`, so *renaming* a policy file away also blocks;
   Critical pipeline changes such as `.github/**` and `scripts/ci/**` are
   never auto-merged — the bootstrap PR #1 merge is the owner-authorized
   manual exception), trusted `quality-gate` success on the exact head SHA
   (with workflow-path provenance `.github/workflows/ci.yml` when the
   check-run's `details_url` resolves a workflow run), and an authenticated
   QA approval on that exact SHA by a
   `TRUSTED_QA_REVIEWERS` reviewer when the matrix required independent QA
   (reviews read across **all pages**, bounded by a fail-closed cap).
   Immediately before the merge call the PR, check-runs, reviews, and files
   are re-fetched and re-decided; a moved head, a `mergeable` value other
   than `true`, or any drift skips. The squash `commit_title`/
   `commit_message` are built only from the PR number and head SHA — no
   author-controlled text or trailers reach the merge commit. External/fork
   PRs never auto-merge.
4. After merge, Cloudflare Workers Builds deploys `main` (active: connection
   verified and every merge since PR #5 has deployed and been verified — see
   [cloudflare-deployment](cloudflare-deployment.md)) and `production-verify`
   checks `/api/health` (commit identity) plus a homepage smoke check with
   bounded retries; live verification activates once the owner sets
   `PRODUCTION_URL`. The first deploy's `commit:"main"` mismatch is fixed by
   the fail-closed resolver (hex SHA or `unknown`) that landed in PR #6
   (`78f0fc6`); its production deploy is verified (health
   `commit=78f0fc6afa42…`, homepage 200 — re-observed first-hand 2026-12-29),
   so `production-verify` now compares real SHAs and still fails closed on any
   invalid value — its only current failure is the unset `PRODUCTION_URL`
   variable (owner step; App gets HTTP 403 on repository variables).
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
| Independent QA (authenticated review on exact SHA, trusted-reviewer allowlist) | **implemented & verified (unit); live QA-bot approval observed** | `tests/unit/independent-qa.test.mjs` — allowlist (`michael-ai-agent[bot]`, `Keepgoing-30`, `michael-ai-qa[bot]`) + unconditional self-approval block (no interim exception — `- QA-Session: independent` grants nothing) unit-tested, incl. QA-bot approval on the exact SHA passing, self-approval/untrusted/stale-SHA failing; review evidence is fetched across all pages via `fetchReviewEvidence` (pagination + HTTP-error + cap-exceeded unit-tested with injected fetch); reviews are ordered defensively (`submitted_at`/`id`) with the latest decisive review per reviewer governing, and a latest `CHANGES_REQUESTED` from **any** reviewer blocks even while a trusted approval stands (unit-tested); a live exact-SHA APPROVED review by `michael-ai-qa[bot]` observed on PR #5 (head `3adf1b21`, 2026-12-29T08:38Z), PR #4 (head `ef54d8a2`, 2026-12-29T08:53Z), and PR #6 (head `2a0854d`, 2026-12-29); a complete live automated merge driven by that approval **has now been observed: PR #6** — QA-bot approval on the exact SHA, review CI green, auto-merge run 52488678407 squash-merged it as `github-actions[bot]` at 2026-12-29T09:12:43Z (`78f0fc6`) with no human merge click. For contrast, PR #5's merge commit `2db939c` was merged by `Keepgoing-30` (human) and PR #4's `6507bb1` by the manual/team path (`merged_by: michael-ai-agent[bot]`) — neither used `auto-merge.mjs` |
| Second QA identity — Michael-AI-QA GitHub App (app id 6445429, slug `michael-ai-qa`, bot `michael-ai-qa[bot]`, perms contents:read/metadata:read/pull_requests:write, selected repo = `collections` only) | **implemented (in the trusted-qa-bot PR); app verified live via GitHub API; live approval observed** | App id/slug/permissions/installation scope read from `/app`, `/app/installations`, `/installation/repositories` on 2026-12-29; allowlist + exception removal implemented and unit-tested; real exact-SHA approvals by `michael-ai-qa[bot]` on PR #5, PR #4, and PR #6 were observed 2026-12-29, and a merge completing through the automated QA gate **has been observed: PR #6** (approval → review CI green → auto-merge run 52488678407 squash-merged `78f0fc6` as `github-actions[bot]`, no human click) |
| Task ledger, wait/collect, merge guards | **implemented & verified** | `tests/unit/task-ledger.test.mjs`, `wait-for-checks`, `collect-failure`, `merge-pr` tests |
| Review-triggered CI rerun (`pull_request_review`) | **implemented; live-observed** | `ci.yml` trigger + classify/quality-gate guards — verified by YAML parse and unit tests, and observed live: review CI run 52485767659 (PR #4, head `ef54d8a`) and run 52487901686 (PR #6, head `2a0854d`, triggered by the QA-bot approval) both completed `success` on `pull_request_review` events |
| `workflow_run` auto-merge (`auto-merge.yml` on completed `CI` runs + `auto-merge.mjs`; `check_suite` unusable — GitHub suppresses it for GitHub-Actions-created suites) incl. trigger-payload validation (conclusion/event/path/head_sha/head-repo id — fork runs blocked), head-SHA PR resolution when `workflow_run.pull_requests` is empty, delivery-policy block (incl. rename-away `previous_filename` evidence and nested `wrangler*` paths), QA allowlist, cross-reviewer `CHANGES_REQUESTED` blocking, all-page review reads, `mergeable===true` guard, quality-gate workflow-path provenance, explicit non-author-controlled squash message, dispatch-failure exit-nonzero alert, evidence helpers | **implemented, unit-verified, and live-observed (PR #6); fork guards not live-tested** | `tests/unit/auto-merge.test.mjs` covers the pure `evaluateAutoMerge` guards (incl. `qa-changes-requested` from any reviewer, nested-wrangler delivery-policy paths, and `quality-gate-wrong-workflow` provenance), the pure `evaluateWorkflowRunTrigger` payload validation (fork/wrong-event/wrong-path/wrong-conclusion/missing-sha/missing-payload all block), `squashCommitMessage` (PR number + head SHA only), `workflowRunIdFromDetailsUrl`, `candidatePrNumbers` (empty `pull_requests` → head-SHA fallback), `fetchPullRequestFiles` (pagination, previous_filename, >300 fail-closed), `gatherEvidence` (head-moved, fetch failure, review pagination, gate-provenance resolution + fail-closed unreadable run), the production-verify dispatch payload, AND an end-to-end `main()` flow with injected fetch + temp event payload (empty-`pull_requests` resolution → squash merge with explicit title/message → dispatch; dispatch failure → exit 1 with the merge standing; fork/wrong-path/wrong-event payloads rejected before any API call; `--pr` override keeps all guards). **A LIVE merge has been observed: PR #6** — auto-merge run 52488202265 correctly skipped while the ruleset required a stale `pull_request` run, then after close/reopen made CI green (run 52488336347) auto-merge run 52488678407 squash-merged head `2a0854d` as `github-actions[bot]` at 2026-12-29T09:12:43Z → `78f0fc6` with the explicit `PR #6 squash 2a0854d` title, and dispatched `production-verify` (run 52488730955). Critical delivery-policy PR #4 stayed unmerged by auto-merge despite green checks (merged manually as `6507bb1`), and **no live external/fork PR was opened** — fork/payload guards remain unit-verified only. Check-run attachment empirically verified (PR #1 head `a1e1fc2`, 32 check-runs incl `quality-gate`) |
| Rollback `--execute` guards (ordering + target evidence + test-mode guard + declared-identity fail-closed + post-rollback health poll) | **implemented & unit-verified; live-unverified** | `tests/unit/rollback-execute.test.mjs` (`worker-identity-undeclared` blocks when no Worker identity is declared); Cloudflare deployments API shape is documented as unverified, default stays `--dry-run` |
| Production deployment (Workers Builds) | **implemented; deploys verified live after every merge** | Worker `collections` connected to `essex-family-research/collections`, production branch `main`, first deploy version `dd27b417-d0b1-44d0-b22b-33dce9c1934e`; `/api/health` 200 + homepage 200 (coordinator-verified 2026-12-29). Every subsequent merge was deployed and verified the same way: health `commit=2db939c…` (PR #5), `commit=6507bb1…` (PR #4), `commit=78f0fc6afa42…` (PR #6 — re-observed first-hand 2026-12-29, homepage 200). Preview/non-production branch builds OFF per Michael's dashboard confirmation — **not team-verified** (Builds API 403, needs `workers-ci.read`; corroborated only by the absence of a Workers Builds check on PR heads). The first deploy's health `commit:"main"` bug is fixed by the fail-closed resolver (`resolveCommit`, hex SHA only else `unknown`) which landed in PR #6 and is verified in production; the `assert-commit-sha.mjs` build-command guard is still planned, and Workers Builds dashboard settings/history (API 403) plus Worker runtime error logs remain unverified — see [cloudflare-deployment](cloudflare-deployment.md) |
| `PRODUCTION_URL` + live verification | **blocked (owner setup — variable pending Michael)** | `production-verify` (workflow id `472631536`) is active: dispatched by auto-merge after the PR #6 merge (run 52488730955, head `78f0fc6`) and on every push, each run failing closed **solely** because the `PRODUCTION_URL` repository variable is unset (App cannot set or read it — HTTP 403 `Resource not accessible by integration`, re-verified first-hand for GET on 2026-12-29; POST also 403, coordinator-verified). Owner one-time step: set `PRODUCTION_URL=https://collections.wudessex.workers.dev`. The script path itself is proven: a local run of `verify-production.mjs` against production with expected SHA `78f0fc6…` passes (ok, health 200, homepage 200 — re-run first-hand 2026-12-29) |
| Native GitHub auto-merge | **unavailable (owner toggle)** | `allow_auto_merge=false`; see [github-settings](github-settings.md) |
