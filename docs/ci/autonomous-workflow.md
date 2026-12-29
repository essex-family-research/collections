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
   verified and first production deploy succeeded — see
   [cloudflare-deployment](cloudflare-deployment.md)) and `production-verify`
   checks `/api/health` (commit identity) plus a homepage smoke check with
   bounded retries; live verification activates once the owner sets
   `PRODUCTION_URL`. The first deploy's `commit:"main"` mismatch is fixed on
   this branch by a fail-closed resolver (hex SHA or `unknown` — see
   [cloudflare-deployment](cloudflare-deployment.md)); the current `main`
   deploy already reports the full SHA, so after this PR deploys the check
   compares real SHAs and still fails closed on any invalid value.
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
| Independent QA (authenticated review on exact SHA, trusted-reviewer allowlist) | **implemented & verified (unit); live QA-bot approval observed** | `tests/unit/independent-qa.test.mjs` — allowlist (`michael-ai-agent[bot]`, `Keepgoing-30`, `michael-ai-qa[bot]`) + unconditional self-approval block (no interim exception — `- QA-Session: independent` grants nothing) unit-tested, incl. QA-bot approval on the exact SHA passing, self-approval/untrusted/stale-SHA failing; review evidence is fetched across all pages via `fetchReviewEvidence` (pagination + HTTP-error + cap-exceeded unit-tested with injected fetch); reviews are ordered defensively (`submitted_at`/`id`) with the latest decisive review per reviewer governing, and a latest `CHANGES_REQUESTED` from **any** reviewer blocks even while a trusted approval stands (unit-tested); a live exact-SHA APPROVED review by `michael-ai-qa[bot]` observed on PR #5 (head `3adf1b21`, 2026-12-29T08:38Z) and PR #4 (head `ef54d8a2`, 2026-12-29T08:53Z); a complete live automated merge driven by that approval has **not** been observed (PR #5's merge commit `2db939c` was merged by `Keepgoing-30`, not by `auto-merge.mjs` — its squash title format `PR #N squash <sha>` did not appear) |
| Second QA identity — Michael-AI-QA GitHub App (app id 6445429, slug `michael-ai-qa`, bot `michael-ai-qa[bot]`, perms contents:read/metadata:read/pull_requests:write, selected repo = `collections` only) | **implemented (in the trusted-qa-bot PR); app verified live via GitHub API; live approval observed** | App id/slug/permissions/installation scope read from `/app`, `/app/installations`, `/installation/repositories` on 2026-12-29; allowlist + exception removal implemented and unit-tested; real exact-SHA approvals by `michael-ai-qa[bot]` on PR #5 and PR #4 were observed 2026-12-29, but a merge completing through the automated QA gate has still **not** been observed |
| Task ledger, wait/collect, merge guards | **implemented & verified** | `tests/unit/task-ledger.test.mjs`, `wait-for-checks`, `collect-failure`, `merge-pr` tests |
| Review-triggered CI rerun (`pull_request_review`) | **implemented** | `ci.yml` trigger + classify/quality-gate guards — verified by YAML parse and unit tests, **not** yet observed on a live review event |
| `workflow_run` auto-merge (`auto-merge.yml` on completed `CI` runs + `auto-merge.mjs`; `check_suite` unusable — GitHub suppresses it for GitHub-Actions-created suites) incl. trigger-payload validation (conclusion/event/path/head_sha/head-repo id — fork runs blocked), head-SHA PR resolution when `workflow_run.pull_requests` is empty, delivery-policy block (incl. rename-away `previous_filename` evidence and nested `wrangler*` paths), QA allowlist, cross-reviewer `CHANGES_REQUESTED` blocking, all-page review reads, `mergeable===true` guard, quality-gate workflow-path provenance, explicit non-author-controlled squash message, dispatch-failure exit-nonzero alert, evidence helpers | **implemented & unit-verified; live-unverified** | `tests/unit/auto-merge.test.mjs` covers the pure `evaluateAutoMerge` guards (incl. `qa-changes-requested` from any reviewer, nested-wrangler delivery-policy paths, and `quality-gate-wrong-workflow` provenance), the pure `evaluateWorkflowRunTrigger` payload validation (fork/wrong-event/wrong-path/wrong-conclusion/missing-sha/missing-payload all block), `squashCommitMessage` (PR number + head SHA only), `workflowRunIdFromDetailsUrl`, `candidatePrNumbers` (empty `pull_requests` → head-SHA fallback), `fetchPullRequestFiles` (pagination, previous_filename, >300 fail-closed), `gatherEvidence` (head-moved, fetch failure, review pagination, gate-provenance resolution + fail-closed unreadable run), the production-verify dispatch payload, AND an end-to-end `main()` flow with injected fetch + temp event payload (empty-`pull_requests` resolution → squash merge with explicit title/message → dispatch; dispatch failure → exit 1 with the merge standing; fork/wrong-path/wrong-event payloads rejected before any API call; `--pr` override keeps all guards). A LIVE merge is **not** covered — the workflow activates only after it lands on `main`, and no live merge has been observed yet. Check-run attachment empirically verified (PR #1 head `a1e1fc2`, 32 check-runs incl `quality-gate`) |
| Rollback `--execute` guards (ordering + target evidence + test-mode guard + declared-identity fail-closed + post-rollback health poll) | **implemented & unit-verified; live-unverified** | `tests/unit/rollback-execute.test.mjs` (`worker-identity-undeclared` blocks when no Worker identity is declared); Cloudflare deployments API shape is documented as unverified, default stays `--dry-run` |
| Production deployment (Workers Builds) | **implemented; first production deploy verified live** | Worker `collections` connected to `essex-family-research/collections`, production branch `main`, first deploy version `dd27b417-d0b1-44d0-b22b-33dce9c1934e`; `/api/health` 200 + homepage 200 (coordinator-verified 2026-12-29). Preview/non-production branch builds OFF per Michael's dashboard confirmation — **not team-verified** (Builds API 403, needs `workers-ci.read`). Known issue: the first deploy reported health `commit:"main"`; the current `main` deploy reports the full SHA (re-observed first-hand 2026-12-29). The fail-closed resolver (`resolveCommit`, hex SHA only else `unknown`) is implemented in this PR — unit-tested and verified against the built preview server (`PUBLIC_COMMIT_SHA=main` → `commit:"unknown"`); the `assert-commit-sha.mjs` build-command guard is still planned — see [cloudflare-deployment](cloudflare-deployment.md) |
| `PRODUCTION_URL` + live verification | **blocked (owner setup — variable pending Michael)** | `production-verify` (workflow id `472631536`) is active but fails closed with an explicit blocker until the owner sets `PRODUCTION_URL` (App cannot: HTTP 403 `actions:read`); once set (after this PR's fail-closed health fix deploys) it verifies the real SHA; until then it stays blocked on the variable alone — the App still gets HTTP 403 on the variable read (re-checked 2026-12-29) |
| Native GitHub auto-merge | **unavailable (owner toggle)** | `allow_auto_merge=false`; see [github-settings](github-settings.md) |
