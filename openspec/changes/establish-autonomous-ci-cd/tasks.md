# Tasks

> **Policy update:** Completed tasks below preserve the delivery history. Their former QA and direct-merge mechanisms were removed by `smart-change-aware-ci`; they are not current requirements.

## 1. Foundation and OpenSpec

- [x] 1.1 Complete `proposal.md`, `design.md`, capability specs, and `tasks.md`; verify `openspec validate establish-autonomous-ci-cd --strict` passes
- [x] 1.2 Add delivery constraints to `openspec/config.yaml` and `AGENTS.md` (risk classification, adaptive gates, security boundaries, OpenSpec usage); verify `openspec validate --all --strict` passes

## 2. Testing Foundation

- [x] 2.1 Add minimal devDependencies (`@astrojs/check`, `typescript`, `playwright`) and npm scripts for typecheck/unit/e2e/openspec/bundle; verify `npm ci` succeeds and `package-lock.json` is consistent
- [x] 2.2 Configure `astro check` type checking and verify `npm run typecheck` passes
- [x] 2.3 Add Node built-in test runner configuration and a first unit test; verify `npm run test:unit` passes
- [x] 2.4 Add Playwright config and smoke E2E tests (home page, `/api/health`) against the production build; verify `npm run test:e2e` passes locally and `tests/e2e` supports impact-based filtering
- [x] 2.5 Add build + Cloudflare bundle validation commands (`npm run build`, `cf deploy --prebuilt --dry-run`) and verify they pass locally
- [x] 2.6 Document the testing stack, commands, and targeted-test selection in `docs/ci/testing.md` and verify documented commands run as written

## 3. Risk Classification Engine

- [x] 3.1 Implement deterministic risk rules and the adaptive gate matrix in `scripts/ci/risk-engine.mjs` with unit tests covering Low/Medium/High/Critical and unknown-scope defaults; verify `npm run test:unit` passes
- [x] 3.2 Implement the git-diff classifier CLI `scripts/ci/classify-risk.mjs` (base/head, file fixtures, AI escalation-only override, JSON output, fail-closed exit); verify fixture tests and a real `main...HEAD` run pass
- [x] 3.3 Document rules, matrix, and tamper handling in `docs/ci/risk-classification.md` and verify the documented examples match unit tests

## 4. Adaptive CI and Quality Gate Aggregator

- [x] 4.1 Implement `.github/workflows/ci.yml` with `classify`, adaptive gate jobs, build artifact reuse, `npm ci`, concurrency, timeouts, minimal permissions, and SHA-pinned actions; verify YAML parses and job graph matches the design
- [x] 4.2 Implement `scripts/ci/aggregate-test-results.mjs` and unit tests for Passed/Failed/Not Required/Skipped Unexpectedly/Cancelled/Timed Out/Blocked and classifier/aggregator failure; verify `npm run test:unit` passes
- [x] 4.3 Implement policy integrity manifest and `scripts/ci/policy-integrity.mjs` with tests that detect workflow/classifier/aggregator tampering; verify `npm run test:unit` passes
- [ ] 4.4 Verify the workflow's required `tests-passed` job runs on every PR-equivalent input and fails on unexpected skips using local fixture simulation; verify no workflow-level path filters exist
- [x] 4.5 Document CI jobs, artifact reuse, and the required `tests-passed` contract in `docs/ci/ci-pipeline.md` and verify it matches `.github/workflows/ci.yml`

## 5. Autonomous PR Management and Self-Healing

- [x] 5.1 Implement `scripts/ci/task-ledger.mjs` with atomic writes and unit tests; verify `npm run test:unit` passes and `.muse/task-ledger.json` is gitignored
- [x] 5.2 Implement `scripts/ci/wait-for-checks.mjs` and `scripts/ci/collect-failure.mjs` with unit tests for status classification and bounded polling; verify `npm run test:unit` passes
- [x] 5.3 Implement `scripts/ci/merge-pr.mjs` with exact-commit, up-to-date-base, conflict, `tests-passed`, and Critical-evidence guards plus dry-run; verify guard unit tests pass
- [x] 5.4 Define the five-round self-healing runbook and evidence rules in `docs/ci/self-healing.md`; verify it matches the retry limit enforced by scripts
- [x] 5.5 Document one-PR-per-task lifecycle, ledger fields, and resumability in `docs/ci/autonomous-workflow.md` and verify it matches implemented scripts

## 6. Auto-Merge Policy and GitHub Settings

- [x] 6.1 Implement `scripts/ci/check-github-settings.mjs` to inspect and report auto-merge/ruleset/branch-protection capability and emit a blocker when unavailable; verify it runs read-only against the repository
- [x] 6.2 Document desired settings, detected Free-plan/private-repo blocker, and the safe fallback path in `docs/ci/github-settings.md`; verify claims match live `gh api` output

## 7. Cloudflare Production Auto-Deployment

- [x] 7.1 Add `version` and `commit` fields to `/api/health` from build-time environment without secrets; verify build + local preview response contains them and unit/E2E checks pass
- [x] 7.2 Implement `scripts/ci/configure-cloudflare-builds.mjs` (dry-run first) for Workers Builds repository/build/deploy settings using `cf`; verify `--dry-run` output and missing-credential handling
- [x] 7.3 Implement `scripts/ci/verify-production.mjs` with bounded retries, timeouts, service/commit verification and non-destructive smoke checks, plus unit tests; verify `npm run test:unit` passes
- [x] 7.4 Document Workers Builds setup, build/deploy commands, required permissions/secrets, and activation blockers in `docs/ci/cloudflare-deployment.md`; verify documented commands match project scripts

## 8. Post-Deployment Recovery and Rollback

- [x] 8.1 Implement rollback decision logic in `scripts/ci/rollback-engine.mjs` with tests for transient failure, newer successful deployment, DB incompatibility, missing stable version, and no-loop guards; verify `npm run test:unit` passes
- [x] 8.2 Implement guarded rollback CLI `scripts/ci/rollback.mjs` using `cf workers versions/deployments` with dry-run and blocked-without-credentials behavior; verify help/dry-run execution (plus the fail-closed `--execute` path — see 11.4)
- [x] 8.3 Add guarded `production-verify` workflow (`workflow_dispatch` with optional `commit` input plus `push`) that fails closed with an explicit blocker when `vars.PRODUCTION_URL` is absent; verify YAML parses
- [x] 8.4 Document rollback procedures, safety distinctions, the guarded `--execute` path (API shape marked unverified), and incident recovery in `docs/ci/rollback.md`; verify it matches `rollback-engine` and `rollback-execute` tests

## 9. Scheduled Maintenance

- [x] 9.1 Add `.github/workflows/nightly.yml` running the Full CI Suite on a nightly schedule and manual dispatch; verify YAML and local script coverage — workflow file is on `main` (cron `17 3 * * *` + `workflow_dispatch`, calls the reusable `ci.yml`), YAML parses; **no scheduled run has fired yet** (0 runs observed via the API 2026-12-29)
- [x] 9.2 Document dependency/security maintenance review and Actions-cost tuning in `docs/ci/maintenance.md`; verify checklist covers advisories, overrides, bundle/build size, and Cloudflare compatibility

## 10. Final Verification, Independent QA, and Delivery

- [ ] 10.1 Run the complete local suite (typecheck, unit, OpenSpec strict, build, bundle dry-run, E2E) and verify all pass (E2E pending in this round)
- [ ] 10.2 Run independent QA review of the final diff and security boundaries, fix confirmed issues, and rerun affected gates
- [x] 10.3 Update `README.md`, `AGENTS.md`, and `docs/ci/overview.md` with architecture, permissions, limitations, and troubleshooting; verify links/commands
- [ ] 10.4 Commit on a feature branch, push, open one Pull Request with risk/gates/evidence, monitor CI, self-heal within limits, and merge only if required checks pass for the exact commit (otherwise report blocker)
- [ ] 10.5 Record the task in the ledger and produce the final report with verified/unverified/blocked status

## 11. Auto-merge workflow, review-triggered CI, and guarded live rollback

- [x] 11.1 Add the `pull_request_review` (submitted/dismissed — `edited` dropped in round 5) trigger to `.github/workflows/ci.yml` with a job-level main-base guard on `classify`, the combined `always()` guard on `tests-passed`, adaptive classify (never `--all-gates` for review events), and `pull-requests: read` + `GITHUB_TOKEN` for the independent-QA job; verify YAML parses
- [x] 11.2 Implement fail-closed `scripts/ci/auto-merge.mjs` (`TRUSTED_AUTHORS`, pure `evaluateAutoMerge`, CLI with squash merge guarded by exact SHA and production-verify dispatch) and `.github/workflows/auto-merge.yml` (originally `check_suite` only; round 5 redesigned the trigger to `workflow_run` on completed `CI` runs — see 15.1 — because GitHub does not fire `check_suite` triggers for suites created by GitHub Actions; default-branch workflow, no PR-code checkout); verify unit tests cover external fork, untrusted author, red/pending/untrusted tests-passed, stale/dismissed/self QA approval, draft, non-main base, and the all-green merge case
- [x] 11.3 Add the `workflow_dispatch` `commit` input and a fail-closed `PRODUCTION_URL` blocker message to `.github/workflows/production-verify.yml`; verify YAML parses and `verify-production.mjs` already covers health + homepage smoke with bounded retries
- [x] 11.4 Extend `scripts/ci/rollback.mjs` with a guarded `--execute` path (credentials + explicit inputs + verified deployments-list ordering + decision-engine guards; dry-run default; deployments API shape marked UNVERIFIED) and unit tests for the new pure functions; verify `--readiness`, `--dry-run`, and `--help` still behave as documented
- [x] 11.5 Update `docs/ci/github-settings.md`, `docs/ci/cloudflare-deployment.md`, `docs/ci/autonomous-workflow.md`, `docs/ci/overview.md`, `docs/ci/ci-pipeline.md`, `AGENTS.md`, and this change's proposal/design/specs with verified live state and the new chain
- [x] 11.6 Observe one live `workflow_run` auto-merge and one live review-triggered CI rerun after this change merges to `main` (both workflows activate only from the default branch) — **both observed 2026-12-29**: review-triggered CI runs 52485767659 (PR #4, `pull_request_review`, head `ef54d8a`) and 52487901686 (PR #6, `pull_request_review`, head `2a0854d`, triggered by the QA-bot approval) completed `success`; auto-merge run 52488202265 correctly skipped while the ruleset required a stale `pull_request` run, then after close/reopen made CI green (run 52488336347) auto-merge run **52488678407 squash-merged PR #6 as `github-actions[bot]` at 2026-12-29T09:12:43Z → `78f0fc6` with the explicit `PR #6 squash 2a0854d` title and no human merge click**, then dispatched `production-verify` (run 52488730955)
- [ ] 11.7 Owner one-time setup: Production Worker `collections` + Cloudflare Workers Builds connection — **done** (first production deploy verified live 2026-12-29: version `dd27b417-d0b1-44d0-b22b-33dce9c1934e`, `/api/health` + homepage 200; every merge since also deployed and verified — `2db939c`, `6507bb1`, `78f0fc6` with health `commit=<merge SHA>` + homepage 200; preview/non-production branch builds OFF per Michael's dashboard confirmation, not team-verified, corroborated by the absence of a Workers Builds check on PR heads). **Remaining:** `PRODUCTION_URL` repository variable pending Michael (App gets HTTP 403 `Resource not accessible by integration` on repository variables — GET re-verified first-hand 2026-12-29, POST also 403); native auto-merge toggle optional and not requested. The section 16 health `commit:"main"` follow-up has landed and is verified (PR #6 → `78f0fc6`, see 16.4/16.6/16.8)

## 12. Round-2 hardening (cross-review fixes)

- [x] 12.1 Delivery-policy auto-merge block: `DELIVERY_POLICY_PATTERNS`/`isDeliveryPolicyPath()` + `changedFiles` guard in `evaluateAutoMerge` (fail-closed when evidence missing), CLI paginated PR-files fetch (≤300, fail-closed), tests for workflow-touching blocked all-green, `scripts/ci` blocked, docs/src allowed; documented the bootstrap PR #1 merge as the owner-authorized manual exception. (Round 3 added the previously missing unit coverage for the CLI fetch itself — see 13.2.)
- [x] 12.2 Trusted QA reviewer allowlist: `TRUSTED_QA_REVIEWERS` exported from `independent-qa.mjs`, enforced in both `evaluateIndependentQa` and `evaluateAutoMerge` (defense in depth); self-approval is unconditionally blocked (author != reviewer, **no** interim exception — the former `- QA-Session: independent` exception and its `QA_SELF_APPROVAL_LOGIN`/`hasIndependentQaSessionLine` machinery were removed once the second QA identity joined the allowlist, see 12.7) + tests for random approver/bot↔human approvals/self-approval (bot, QA bot, human) and stale-SHA approvals; history of the interim exception and its removal documented in `docs/ci/github-settings.md`
- [x] 12.3 Auto-merge CLI freshness: `gatherEvidence` re-fetches PR, check-runs, reviews, and files immediately before the merge call and re-decides; head-moved-since-the-triggering-`workflow_run` payload (guard `head-moved-since-trigger`; renamed from `head-moved-since-suite` in round 5) and `mergeable=null` block as exit-0 skips; exact-head-SHA check lookup kept and its empirical verification (PR #1 head `a1e1fc2`, 32 check-runs incl `tests-passed`) documented. (Round 3 strengthened `mergeable` to strictly `true` — see 13.3 — and added unit tests for `gatherEvidence` — see 13.4.)
- [x] 12.4 Rollback execute hardening: `evaluateRollbackTarget` (stable version in evidence + active deployment = failed ref) required before POST, post-POST bounded `/api/health` poll via `verifyRollbackHealth` (injectable fetch; failure = exit 1, never re-run rollback; unset `PRODUCTION_URL` = reported unverified), test-mode guard (`ROLLBACK_TEST_MODE=true` + worker name containing `rollback-test`) — all unit-tested; dry-run stays the default and `--execute` was never run live
- [x] 12.5 `verify-production.mjs` full-flow unit tests added (health commit match + homepage 200 smoke + fail-closed `PRODUCTION_URL` message); script already implemented both checks
- [x] 12.6 Docs/OpenSpec/AGENTS/policy-manifest updated for 12.1–12.5 with implemented-vs-verified honesty; policy manifest regenerated (`policy-integrity --update`)
- [x] 12.7 Owner one-time setup to remove the interim QA exception: second QA GitHub App **Michael-AI-QA** registered (app id `6445429`, slug `michael-ai-qa`, bot login `michael-ai-qa[bot]`, permissions contents:read/metadata:read/pull_requests:write, selected repositories = `collections` only — all verified live via the GitHub API on 2026-12-29) and added to `TRUSTED_QA_REVIEWERS` in `scripts/ci/independent-qa.mjs`; the interim self-approval exception (`QA_SELF_APPROVAL_LOGIN`, `hasIndependentQaSessionLine`, `- QA-Session: independent`) removed from `independent-qa.mjs` and `auto-merge.mjs`, tests updated (QA-bot exact-SHA approval passes; bot/QA-bot/human self-approval fails; untrusted reviewer fails; stale SHA fails), docs/OpenSpec/AGENTS updated. **Now verified live (2026-12-29):** exact-SHA `michael-ai-qa[bot]` approvals on PR #4 (`ef54d8a`) and PR #6 (`2a0854d`), and — the decisive observation — PR #6's approval satisfying the gate and driving `auto-merge.mjs` to the squash merge (`78f0fc6`, run 52488678407) with no human click; PR #5 (`3adf1b21`) also carries a QA-bot approval but was merged by a human. No live external/fork PR was opened (fork guards remain unit-verified only)

## 13. Round-3 hardening (independent-QA FAIL findings)

All items verified by local gates only (`test:unit`, `typecheck`, `build`,
`bundle:validate`, `openspec:validate`); no commit/push was made in this
round per the task instructions, and none of the fixed behavior has yet been
observed live.

- [x] 13.1 Rename bypass (Critical): `parseUnifiedDiff` routes the rename/copy
  OLD path (`rename from`/`copy from` fallback for content-identical renames,
  plus the `---` header) through risk classification, and
  `fetchPullRequestFiles` includes `previous_filename` in the changed-file
  evidence — renaming `.github/workflows/ci.yml` or `cloudflare.config.ts`
  away now classifies Critical + independentQa and blocks auto-merge.
  Tests: rename/copy classification in `classify-risk.test.mjs`
  (workflow-away, config-away, copy, and a Low rename control) and
  `previous_filename` + rename-away block in `auto-merge.test.mjs`.
- [x] 13.2 CLI evidence coverage (Medium): unit tests now exercise
  `fetchPullRequestFiles` (multi-page pagination, `previous_filename`,
  >300 fail-closed, non-array/HTTP/network failure), `gatherEvidence`
  (head-moved-since-suite, changed-file fetch failure, hard network failure,
  all-page review reads when QA is required, no review fetch when not), and
  the `dispatchProductionVerify` payload shape (`{ref:"main",
  inputs:{commit}}`, exported for testing). Docs/tasks wording corrected to
  state exactly what is and is not covered (round 5 later added end-to-end
  `main()` unit coverage with injected fetch and a temp event payload — see
  15.2/15.4; a live `workflow_run` merge remains unverified).
- [x] 13.3 Reviews pagination (High): shared fail-closed bounded collector
  `scripts/ci/paginate.mjs` (`collectPages`, 100/page, 10-page/1000-item cap,
  error when exceeded) used by both `independent-qa.mjs`
  (`fetchReviewEvidence`, fetch injectable) and `auto-merge.mjs`
  (`gatherEvidence`). Tests: pure `paginate.test.mjs` + mocked-fetch tests in
  `independent-qa.test.mjs` and `auto-merge.test.mjs`.
- [x] 13.4 Mergeable fail-open (Medium): `evaluateAutoMerge` and the
  pre-merge re-fetch now require `mergeable === true` (`null` → pending guard,
  `false`/absent → `mergeable-not-true` guard). Test fixture includes
  `mergeable: true`; absent/undefined/`false` blocked tests added.
- [x] 13.5 Rollback health (Low): `verifyRollbackHealth` reuses
  `requestJson`/`validateHealth` from `verify-production.mjs` (HTTP status,
  service identity, present version, timeout-bounded fetch) in addition to
  the commit match. Tests updated to the full health contract + new
  service/version/status/fetch-error cases.
- [x] 13.6 `production-verify.yml` passes the commit input via the
  `EXPECTED_COMMIT_SHA` env var; no GitHub expression is interpolated into
  the `run` script.
- [x] 13.7 Delivery-policy patterns extended with `cloudflare.config.js/mjs`
  and `wrangler*.{toml,json,jsonc}` (+ tests).
- [x] 13.8 Policy manifest regenerated; docs/OpenSpec/AGENTS/ledger updated
  honestly for 13.1–13.7.

## 14. Round-4 hardening (independent-QA FAIL findings)

All items verified by local gates only (`test:unit`, `typecheck`, `build`,
`bundle:validate`, `openspec:validate`); no commit/push was made in this
round per the task instructions, and none of the fixed behavior has yet been
observed live.

- [x] 14.1 Diff path spoofing (Critical): `parseUnifiedDiff` now reads
  `---`/`+++` file headers ONLY before the first `@@` hunk, so hunk content
  that renders as a header (added `++ b/docs/notes.md` → `+++ b/…`, removed
  `-- a/docs/notes.md` → `--- a/…`) can no longer overwrite the parsed path;
  the `diff --git` header remains the always-present fallback. Tests:
  spoofed-add and spoofed-delete fixtures in `classify-risk.test.mjs` both
  stay High + independentQa.
- [x] 14.2 Cross-reviewer revocation (High): `latestDecisiveReviews` sorts
  reviews defensively by `submitted_at` (tie-broken by `id`) before the
  per-reviewer latest wins, and the new `findBlockingChangesRequested`
  helper makes a latest CHANGES_REQUESTED review from ANY user block both
  `evaluateIndependentQa` and `evaluateAutoMerge` (`qa-changes-requested`
  guard) even while a trusted approval stands; a DISMISSED latest review of
  the approver still removes that approval. Trusted approval on the exact
  head SHA remains required. Tests in `independent-qa.test.mjs` and
  `auto-merge.test.mjs` (other-reviewer CR, untrusted-reviewer CR,
  out-of-order dismissal, out-of-order latest approval, sort unit test).
- [x] 14.3 Rollback declared identity (High): `evaluateExecuteRequest` fails
  closed with `worker-identity-undeclared` when `declaredWorker` is
  null/absent — without a declared Worker identity the mismatch guard would
  be vacuous. Test in `rollback-execute.test.mjs`.
- [x] 14.4 Nested wrangler delivery-policy paths (Medium):
  `DELIVERY_POLICY_PATTERNS` now matches `wrangler*.{toml,json,jsonc,json5}`
  at the repo root OR in any directory; nested paths (e.g.
  `config/deploy/wrangler.toml`) block auto-merge. Tests in
  `auto-merge.test.mjs`.
- [x] 14.5 Policy manifest regenerated; spec deltas (risk-classification,
  autonomous-pr-delivery, deployment-and-recovery), docs, and the task
  ledger updated honestly for 14.1–14.4.

## 15. Round-5 trigger redesign (security review CRITICAL)

All items verified by local gates only (`test:unit`, `typecheck`, `build`,
`bundle:validate`, `openspec:validate`); no commit/push was made in this
round per the task instructions, and none of the new trigger behavior has
yet been observed live (the workflow activates only after it lands on
`main`).

- [x] 15.1 Trigger moved `check_suite` → `workflow_run`:
  `.github/workflows/auto-merge.yml` now triggers on `workflow_run`
  `workflows: ["CI"]`, `types: [completed]`. Why: GitHub does not fire
  `check_suite` trigger events for check suites created by GitHub Actions
  runs, so the old trigger would never fire when our own CI's tests-passed
  finished. Job-level `conclusion == 'success'` pre-filter kept; still
  default-branch-only, no PR checkout, permissions unchanged
  (`contents`/`pull-requests` write, `checks` read, `actions` write).
- [x] 15.2 Trigger payload validation (pure `evaluateWorkflowRunTrigger`):
  conclusion `success`, event in {pull_request, pull_request_review}, path
  `.github/workflows/ci.yml`, non-empty `head_sha`, and
  `head_repository.id == repository.id` (fork runs and missing ids block
  before any API call; invalid payloads exit 0 with skip reasons). Candidate
  PRs resolve from `workflow_run.pull_requests` with an open-PR head-SHA
  lookup fallback (the list is frequently empty). Guard renames:
  `head-moved-since-suite` → `head-moved-since-trigger`. Tests cover
  fork/wrong-event/wrong-path/wrong-conclusion/missing-payload rejection,
  empty-`pull_requests` resolution, and the `--pr` operator override.
- [x] 15.3 Explicit squash message (pure `squashCommitMessage`): merge body
  carries `commit_title`/`commit_message` built ONLY from the PR number and
  head SHA — PR title/body/commit messages are never copied, so no
  author-controlled text or trailers reach the merge commit. Tests assert
  exact shape and absence of hostile trailer patterns; `main()` test asserts
  the actual PUT body.
- [x] 15.4 Production-verify dispatch failure is now an ALERT: recorded in
  the output JSON (`alerts` + per-record `alert`), printed to stderr, and
  reflected in a nonzero exit code — the merge itself stands (never unmerged)
  and is never silently downgraded to a warning. Tested via `main()` with an
  injected failing dispatch (exit 1 + merge still called).
- [x] 15.5 Test-result workflow provenance: `workflowRunIdFromDetailsUrl`
  extracts `actions/runs/{id}` from the check-run `details_url`;
  `gatherEvidence` fetches that run and requires path
  `.github/workflows/ci.yml` (unreadable run or missing path fails closed
  with `tests-passed-workflow-unverified`); when no run id is resolvable the
  enforced minimum stands (GitHub Actions app allowlist + exact success +
  latest-id). `evaluateAutoMerge` gains the `tests-passed-wrong-workflow`
  guard. Tests: wrong path blocks, ci.yml/null provenance pass, unreadable
  run fails closed.
- [x] 15.6 `ci.yml` `pull_request_review` types reduced to
  `[submitted, dismissed]` (`edited` dropped — body edits must not
  re-trigger CI); workflow comment + spec requirement + docs updated.
- [x] 15.7 Docs/OpenSpec/AGENTS/tasks/ledger updated: `check_suite` →
  `workflow_run` everywhere with the Actions-suite-suppression rationale;
  honest status wording (payload validation, squash message, dispatch alert,
  provenance, and the end-to-end `main()` flow are now unit-verified with
  injected fetch; a LIVE merge and a live review-triggered rerun remain
  unobserved); policy manifest regenerated.

## 16. Production deploy status + health commit diagnosis (follow-up round, docs only)

- [x] 16.1 Status corrected across `docs/ci/*` and this change: Workers
  Builds connected and first production deploy **verified live** (version
  `dd27b417-d0b1-44d0-b22b-33dce9c1934e`, `/api/health` + homepage 200,
  coordinator-verified 2026-12-29); previous "Worker missing / Builds 403 /
  deployment blocked on dashboard" statements replaced. Preview/non-production
  branch builds recorded as OFF **per Michael's dashboard confirmation, not
  team-verified** (Builds API still 403 without `workers-ci.read`). No health
  or code behavior changed in this round.
- [x] 16.2 Health `commit:"main"` root cause diagnosed with local
  reproduction: `src/pages/api/health.ts:10` inlines
  `import.meta.env.PUBLIC_COMMIT_SHA` at build time (no runtime env read; no
  `"main"` fallback exists anywhere in the repo — verified by building with
  the value set/unset/empty: literal sha / `"unknown"` / `""`). Production's
  `"main"` therefore came from the build-container value of
  `PUBLIC_COMMIT_SHA` (either `$WORKERS_CI_COMMIT_SHA` expanding to `main` or
  dashboard command/variable drift from the documented
  `PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build`); **which one is
  unverified** — Builds API 403, owner must read Worker → Settings → Build.
  Full write-up: `docs/ci/cloudflare-deployment.md` "Known issue" section.
- [x] 16.3 `production-verify` commit-mismatch verdict recorded: it **would
  fail closed** (`.github/workflows/production-verify.yml:42` passes
  `EXPECTED_COMMIT_SHA`; `scripts/ci/verify-production.mjs:52` reports
  `commit mismatch: expected <sha>, got main` → exit 1), as would the
  post-`--execute` rollback health poll (same `validateHealth`). Recommended
  order: health fix first, then `PRODUCTION_URL`.
- [ ] 16.4 Follow-up QA-required PR (NOT this Critical PR): implement the
  planned health fix — pure commit-resolution helper (hex SHA only, else
  `unknown`), CI build guard `scripts/ci/assert-commit-sha.mjs`, unit tests,
  then verify `production-verify` reports the pushed main SHA after deploy.
  **Partial:** the helper + unit tests landed in PR #6 (head `2a0854d`,
  squash `78f0fc6`, auto-merge run 52488678407) and its deploy is verified —
  production `/api/health` reports `commit=78f0fc6afa42c1a9fc9e053ba4310b4cc3bbdf2b`
  with homepage 200 (first-hand 2026-12-29); still open — the
  `scripts/ci/assert-commit-sha.mjs` build guard (not implemented; kept out of
  PR #6's scope deliberately) and the workflow-level `production-verify` run
  (dispatch run 52488730955 fails on `PRODUCTION_URL` alone — 16.5).
- [ ] 16.5 Owner: set `PRODUCTION_URL` (pending Michael) and confirm the
  effective Workers Builds command/variables (closes 16.2). The variable step
  is re-confirmed blocked: App GET (single + list) and POST on repository
  variables return HTTP 403 `Resource not accessible by integration`
  (GET re-verified first-hand 2026-12-29; POST coordinator-verified). Expected
  value: `https://collections.wudessex.workers.dev`. The script path is
  proven without it: local `verify-production.mjs --url
  https://collections.wudessex.workers.dev --commit 78f0fc6…` → `ok: true`
  (re-run first-hand 2026-12-29).
- [x] 16.6 Health fail-closed fix implemented in this PR (the 16.4
  follow-up, minus the build guard): pure `resolveCommit`
  (`src/lib/commit.mjs`, JSDoc-typed; importable from `health.ts` under
  `astro check` and from `node --test`) — only a lowercase-normalized hex
  SHA (7–40 chars) is reported; `"main"`, `""`, `undefined`/`null`,
  non-hex text, and 41+-char hex all resolve to `unknown` — used by
  `src/pages/api/health.ts` on `PUBLIC_COMMIT_SHA`, with unit tests
  `tests/unit/health-commit.test.mjs`. Local gates: typecheck 0 errors,
  unit 323/323, build OK, integration 4/4, `openspec validate --all
  --strict` 1/1. Build-artifact + runtime proof: `PUBLIC_COMMIT_SHA=main
  npm run build` inlines `var COMMIT = resolveCommit("main")` (the old
  `var COMMIT = "main"` cannot be produced) and the built preview server
  reports `commit:"unknown"`; a full-SHA build round-trips that SHA at
  runtime. Production behavior of the fix **is now verified**: PR #6 merged
  via auto-merge (`78f0fc6`) and the deploy reports that exact SHA with
  homepage 200 (first-hand 2026-12-29); only the workflow-level
  `production-verify` run remains blocked on 16.5.
- [x] 16.7 Live status re-observed 2026-12-29 (read-only API/HTTP):
  production `/api/health` reports `commit =
  2db939cf6dc05297740076860357b1ca6a106f6a` (current main SHA) with
  homepage 200 — the first deploy's `"main"` is no longer served;
  `michael-ai-qa[bot]` APPROVED reviews exist on the exact heads of PR #5
  (`3adf1b21`; merged by `Keepgoing-30`, not by `auto-merge.mjs`) and PR #4
  (open, `ef54d8a2`); `PRODUCTION_URL` still returns HTTP 403 for the App
  (pending Michael) so `production-verify` keeps failing closed until set;
  preview builds OFF remains Michael-confirmed, not team-verified (Builds
  API 403 unchanged).
- [x] 16.8 Live delivery proof round recorded 2026-12-29 (docs-only status
  update; read-only GitHub API + production HTTP evidence, first-hand
  re-verified while writing this entry):
  - **PR #5** merged by Michael (`Keepgoing-30`) → `2db939c`; deploy verified
    health `commit=2db939c…`, homepage 200.
  - **PR #4** (Critical — delivery-policy): DeepSeek QA PASS `ef54d8a`
    (321/321), `michael-ai-qa[bot]` APPROVED that exact SHA, review CI
    52485767659 (`pull_request_review`) and close/reopen `pull_request` CI
    52486169578 both success, merged by the manual/team path (API
    `merged_by: michael-ai-agent[bot]`, 08:58:35Z) as `6507bb1` — **never
    auto-merged**, exactly per the Critical rule even when all green; deploy
    verified health `commit=6507bb1…`, homepage 200.
  - **PR #6** (High — health fail-closed): implemented by MiMo; DeepSeek QA
    PASS `2a0854d` (331/331); QA-bot APPROVED that exact SHA; review CI
    52487901686 success; auto-merge run 52488202265 did **not** merge while
    the ruleset required a stale `pull_request` run (fail-closed skip);
    close/reopen → `pull_request` CI 52488336347 success → **auto-merge run
    52488678407 merged PR #6 as `github-actions[bot]` at
    2026-12-29T09:12:43Z, squash `78f0fc6` — NO human merge click (the
    QA-required auto-merge live proof)**; deploy verified health
    `commit=78f0fc6…`, homepage 200.
  - `production-verify` dispatched by auto-merge (run 52488730955) and on
    pushes: fails **solely** on the unset `PRODUCTION_URL` repository
    variable; App GET/POST on repository variables = HTTP 403 `Resource not
    accessible by integration` (GET re-verified first-hand). Owner one-time
    step: set `PRODUCTION_URL=https://collections.wudessex.workers.dev`.
    Local `verify-production.mjs` against production with expected SHA
    `78f0fc6…` passes (re-run first-hand).
  - External/fork: auto-merge guards + ruleset (no bypass actors, squash
    only, strict `tests-passed`) verified in code/settings — **no live fork
    test performed**; preview branch builds OFF is Michael-confirmed and
    corroborated by the absence of a Workers Builds check on PR heads, **not
    dashboard-verified**.
  - Still unverified/unimplemented: Workers Builds dashboard
    settings/history (API 403), Worker runtime error logs,
    `scripts/ci/assert-commit-sha.mjs` build guard (**not implemented** —
    planned), and the pre-existing cosmetic risk-engine `files:[null]`
    rendering noted by QA (no classification impact). Full run-by-run
    record: `docs/ci/auto-merge-proof.md`.

## Workflow follow-up

- Archive this OpenSpec change after the implementation and verification are accepted.
- Sync the resulting capabilities into `openspec/specs/` when archiving.
