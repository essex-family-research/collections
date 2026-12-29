# Tasks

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
- [x] 4.2 Implement `scripts/ci/aggregate-quality-gate.mjs` and unit tests for Passed/Failed/Not Required/Skipped Unexpectedly/Cancelled/Timed Out/Blocked and classifier/aggregator failure; verify `npm run test:unit` passes
- [x] 4.3 Implement policy integrity manifest and `scripts/ci/policy-integrity.mjs` with tests that detect workflow/classifier/aggregator tampering; verify `npm run test:unit` passes
- [ ] 4.4 Verify the workflow's required `quality-gate` job runs on every PR-equivalent input and fails on unexpected skips using local fixture simulation; verify no workflow-level path filters exist
- [x] 4.5 Document CI jobs, artifact reuse, and the required `quality-gate` contract in `docs/ci/ci-pipeline.md` and verify it matches `.github/workflows/ci.yml`

## 5. Autonomous PR Management and Self-Healing

- [x] 5.1 Implement `scripts/ci/task-ledger.mjs` with atomic writes and unit tests; verify `npm run test:unit` passes and `.muse/task-ledger.json` is gitignored
- [x] 5.2 Implement `scripts/ci/wait-for-checks.mjs` and `scripts/ci/collect-failure.mjs` with unit tests for status classification and bounded polling; verify `npm run test:unit` passes
- [x] 5.3 Implement `scripts/ci/merge-pr.mjs` with exact-commit, up-to-date-base, conflict, `quality-gate`, and Critical-evidence guards plus dry-run; verify guard unit tests pass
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

- [ ] 9.1 Add `.github/workflows/nightly.yml` running the Full CI Suite on a nightly schedule and manual dispatch; verify YAML and local script coverage
- [x] 9.2 Document dependency/security maintenance review and Actions-cost tuning in `docs/ci/maintenance.md`; verify checklist covers advisories, overrides, bundle/build size, and Cloudflare compatibility

## 10. Final Verification, Independent QA, and Delivery

- [ ] 10.1 Run the complete local suite (typecheck, unit, OpenSpec strict, build, bundle dry-run, E2E) and verify all pass (E2E pending in this round)
- [ ] 10.2 Run independent QA review of the final diff and security boundaries, fix confirmed issues, and rerun affected gates
- [x] 10.3 Update `README.md`, `AGENTS.md`, and `docs/ci/overview.md` with architecture, permissions, limitations, and troubleshooting; verify links/commands
- [ ] 10.4 Commit on a feature branch, push, open one Pull Request with risk/gates/evidence, monitor CI, self-heal within limits, and merge only if required checks pass for the exact commit (otherwise report blocker)
- [ ] 10.5 Record the task in the ledger and produce the final report with verified/unverified/blocked status

## 11. Check-suite auto-merge, review-triggered CI, and guarded live rollback

- [x] 11.1 Add the `pull_request_review` (submitted/edited/dismissed) trigger to `.github/workflows/ci.yml` with a job-level main-base guard on `classify`, the combined `always()` guard on `quality-gate`, adaptive classify (never `--all-gates` for review events), and `pull-requests: read` + `GITHUB_TOKEN` for the independent-QA job; verify YAML parses
- [x] 11.2 Implement fail-closed `scripts/ci/auto-merge.mjs` (`TRUSTED_AUTHORS`, pure `evaluateAutoMerge`, CLI with squash merge guarded by exact SHA and production-verify dispatch) and `.github/workflows/auto-merge.yml` (`check_suite` only, default-branch workflow, no PR-code checkout); verify unit tests cover external fork, untrusted author, red/pending/untrusted quality-gate, stale/dismissed/self QA approval, draft, non-main base, and the all-green merge case
- [x] 11.3 Add the `workflow_dispatch` `commit` input and a fail-closed `PRODUCTION_URL` blocker message to `.github/workflows/production-verify.yml`; verify YAML parses and `verify-production.mjs` already covers health + homepage smoke with bounded retries
- [x] 11.4 Extend `scripts/ci/rollback.mjs` with a guarded `--execute` path (credentials + explicit inputs + verified deployments-list ordering + decision-engine guards; dry-run default; deployments API shape marked UNVERIFIED) and unit tests for the new pure functions; verify `--readiness`, `--dry-run`, and `--help` still behave as documented
- [x] 11.5 Update `docs/ci/github-settings.md`, `docs/ci/cloudflare-deployment.md`, `docs/ci/autonomous-workflow.md`, `docs/ci/overview.md`, `docs/ci/ci-pipeline.md`, `AGENTS.md`, and this change's proposal/design/specs with verified live state and the new chain
- [ ] 11.6 Observe one live `check_suite` auto-merge and one live review-triggered CI rerun after this change merges to `main` (both workflows activate only from the default branch)
- [ ] 11.7 Owner one-time setup remains blocked: Production Worker `collections` + Cloudflare Workers Builds connection + `PRODUCTION_URL` (native auto-merge toggle optional and not requested)

## 12. Round-2 hardening (cross-review fixes)

- [x] 12.1 Delivery-policy auto-merge block: `DELIVERY_POLICY_PATTERNS`/`isDeliveryPolicyPath()` + `changedFiles` guard in `evaluateAutoMerge` (fail-closed when evidence missing), CLI paginated PR-files fetch (≤300, fail-closed), tests for workflow-touching blocked all-green, `scripts/ci` blocked, docs/src allowed; documented the bootstrap PR #1 merge as the owner-authorized manual exception. (Round 3 added the previously missing unit coverage for the CLI fetch itself — see 13.2.)
- [x] 12.2 Trusted QA reviewer allowlist: `TRUSTED_QA_REVIEWERS` exported from `independent-qa.mjs`, enforced in both `evaluateIndependentQa` and `evaluateAutoMerge` (defense in depth), documented interim self-approval exception (`- QA-Session: independent`, bot only) + tests for random approver/bot↔human approvals/self-approval with and without the line; residual risk and second-QA-App recommendation documented in `docs/ci/github-settings.md`
- [x] 12.3 Auto-merge CLI freshness: `gatherEvidence` re-fetches PR, check-runs, reviews, and files immediately before the merge call and re-decides; head-moved-since-`check_suite` and `mergeable=null` block as exit-0 skips; exact-head-SHA check lookup kept and its empirical verification (PR #1 head `a1e1fc2`, 32 check-runs incl `quality-gate`) documented. (Round 3 strengthened `mergeable` to strictly `true` — see 13.3 — and added unit tests for `gatherEvidence` — see 13.4.)
- [x] 12.4 Rollback execute hardening: `evaluateRollbackTarget` (stable version in evidence + active deployment = failed ref) required before POST, post-POST bounded `/api/health` poll via `verifyRollbackHealth` (injectable fetch; failure = exit 1, never re-run rollback; unset `PRODUCTION_URL` = reported unverified), test-mode guard (`ROLLBACK_TEST_MODE=true` + worker name containing `rollback-test`) — all unit-tested; dry-run stays the default and `--execute` was never run live
- [x] 12.5 `verify-production.mjs` full-flow unit tests added (health commit match + homepage 200 smoke + fail-closed `PRODUCTION_URL` message); script already implemented both checks
- [x] 12.6 Docs/OpenSpec/AGENTS/policy-manifest updated for 12.1–12.5 with implemented-vs-verified honesty; policy manifest regenerated (`policy-integrity --update`)
- [ ] 12.7 Owner one-time setup to remove the interim QA exception: register a second QA GitHub App identity and add it to `TRUSTED_QA_REVIEWERS`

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
  state exactly what is and is not covered (the end-to-end `main()` merge
  flow and live `check_suite` remain unverified).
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

## Workflow follow-up

- Archive this OpenSpec change after the implementation and verification are accepted.
- Sync the resulting capabilities into `openspec/specs/` when archiving.
