# Auto-merge and delivery proof (2026-12-28/29)

> Historical record only. These runs used the former independent-QA and
> direct-merger design. That design was retired by `smart-change-aware-ci`;
> current policy is documented in `docs/ci/overview.md` and
> `docs/ci/github-settings.md`.

Live status record for the autonomous pipeline: what has been implemented, what
has been verified live, and what remains unverified. SHAs, run ids, and
timestamps below were read back from the GitHub API and production HTTP checks
on 2026-12-29 (first-hand re-verified while writing this document).

## Observed delivery history

- **PR #1** bootstrap merged to main at `1c7f846` after CI green (run
  52470110299) and DeepSeek independent QA PASS on exact head `c90434f` —
  the documented owner-authorized manual merge of the delivery-policy files.
- **PR #2** red-CI proof: intentionally failing test, CI failure, merge attempt
  rejected by the ruleset (required `tests-passed` failing). A fix push reran
  CI. PR #2 also proved GitHub blocks the App bot approving its own PR
  (HTTP 422 "Can not approve your own pull request"), which is why a distinct
  QA identity was needed before QA-required auto-merge could complete. PR #2
  was closed unmerged; its test landed with that identity in place.
- **PR #5** (QA allowlist change) merged by Michael (`Keepgoing-30`) at
  `2db939c` on 2026-12-29T08:50:11Z — a **human** merge, not auto-merge.
  Workers Builds deploy verified: health `commit=2db939cf…`, homepage 200.
- **PR #4** (Critical — delivery-policy: `scripts/ci/**`):
  - DeepSeek independent QA PASS on exact head `ef54d8a` (321/321);
  - `michael-ai-qa[bot]` APPROVED that exact SHA;
  - review-triggered CI run 52485767659 (`pull_request_review`, head
    `ef54d8a`) success; close/reopen `pull_request` CI run 52486169578
    (head `ef54d8a`) success;
  - merged by the **manual/team path** (API `merged_by: michael-ai-agent[bot]`,
    2026-12-29T08:58:35Z) as squash `6507bb1` — **never auto-merged**, exactly
    as the delivery-policy rule requires for Critical PRs even when all green;
  - Workers Builds deploy verified: health `commit=6507bb1…`, homepage 200.
- **PR #6** (High — health fail-closed fix): **the QA-required auto-merge live
  proof.**
  - Implemented by MiMo; DeepSeek independent QA PASS on exact head `2a0854d`
    (331/331); `michael-ai-qa[bot]` APPROVED that exact SHA.
  - Review-triggered CI run 52487901686 (`pull_request_review`, head
    `2a0854d`, triggered by the QA-bot approval) success.
  - Auto-merge run 52488202265 completed **without merging**: the ruleset still
    required the then-stale `pull_request` `tests-passed`, so auto-merge
    skipped (fail-closed, by design).
  - Close/reopen → `pull_request` CI run 52488336347 (head `2a0854d`) success →
    **Auto merge workflow run 52488678407 squash-merged PR #6 as
    `github-actions[bot]` at 2026-12-29T09:12:43Z, merge commit `78f0fc6`
    (squash title `PR #6 squash 2a0854d` — the explicit non-author-controlled
    format). No human clicked merge.**
  - Workers Builds deploy verified: health `commit=78f0fc6afa42…`, homepage 200
    (re-observed first-hand 2026-12-29).

PR #6 is the first complete live run of the full QA-required chain:
independent-QA gate satisfied by the second QA identity (`michael-ai-qa[bot]`
exact-SHA approval) → `workflow_run` auto-merge of a High PR with zero manual
intervention. PR #4 in the same window proves the complementary Critical
behavior: a fully green delivery-policy PR is still never auto-merged.

## Post-merge verification (`production-verify`)

- `production-verify` is dispatched by auto-merge immediately after the merge
  (run 52488730955, `workflow_dispatch`, head `78f0fc6`, created 2026-12-29T09:12:45Z)
  and on pushes. It **fails closed for one reason only: the `PRODUCTION_URL`
  repository variable is unset** (run 52488730955 failed at the "Verify
  production identity and health" step).
- Reading or setting that variable from the repository App returns HTTP 403
  `Resource not accessible by integration` — re-verified first-hand for GET
  (both the single-variable and list endpoints) on 2026-12-29; the earlier
  POST attempt also returned 403 (coordinator-verified).
- **Owner one-time step:** Michael sets `PRODUCTION_URL` to
  `https://collections.wudessex.workers.dev`. Until then the workflow stays
  fail-closed with its explicit blocker — this is a missing owner setting, not
  a code defect.
- The local script path is sound: `node scripts/ci/verify-production.mjs
  --url https://collections.wudessex.workers.dev --commit 78f0fc6…` passes
  against production right now (`ok: true`, health 200, homepage 200) —
  re-run first-hand 2026-12-29 (coordinator-verified earlier the same day).

## External / fork posture (verified in code and settings; **no live fork test**)

- Auto-merge guards on external/fork PRs: `head_repository.id ==
  repository.id` in the trigger-payload validation (fork runs are blocked
  before any API read), head repository == this repository in
  `evaluateAutoMerge`, `TRUSTED_AUTHORS`, delivery-policy files never
  auto-merged, and the trusted `tests-passed` check-run on the exact head SHA.
- Ruleset **Protect Main Branch** is active on `main` (read-only API
  inspection): pull requests required, required check `tests-passed`, strict
  up-to-date requirement, squash-only/linear history, **no bypass actors**.
- Preview/non-production branch builds are OFF — Michael-confirmed;
  corroborated by the absence of any Workers Builds check on PR head commits
  (observed across PRs), **not** dashboard-verified (Builds API 403).
- **No live external/fork PR was ever opened** — fork blocking is evidenced by
  unit tests, payload validation, and the settings/ruleset reads above, not by
  a live fork attempt.

## Still unverified or not implemented

- **Workers Builds dashboard settings and build history:** API returns HTTP
  403 for the team token (`workers-ci.read` needed) — owner-dashboard-only.
- **Worker runtime error logs:** not readable from this environment.
- **`scripts/ci/assert-commit-sha.mjs` build-command guard:** not implemented
  yet (planned) — see `docs/ci/cloudflare-deployment.md`.
- **Risk classifier cosmetic `files:[null]` rendering** in classified output,
  noted by independent QA — pre-existing, no effect on classification results
  or gates.
