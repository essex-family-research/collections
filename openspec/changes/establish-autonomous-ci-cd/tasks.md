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
- [ ] 3.2 Implement the git-diff classifier CLI `scripts/ci/classify-risk.mjs` (base/head, file fixtures, AI escalation-only override, JSON output, fail-closed exit); verify fixture tests and a real `main...HEAD` run pass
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
- [ ] 5.3 Implement `scripts/ci/merge-pr.mjs` with exact-commit, up-to-date-base, conflict, `quality-gate`, and Critical-evidence guards plus dry-run; verify guard unit tests pass
- [x] 5.4 Define the five-round self-healing runbook and evidence rules in `docs/ci/self-healing.md`; verify it matches the retry limit enforced by scripts
- [x] 5.5 Document one-PR-per-task lifecycle, ledger fields, and resumability in `docs/ci/autonomous-workflow.md` and verify it matches implemented scripts

## 6. Auto-Merge Policy and GitHub Settings

- [x] 6.1 Implement `scripts/ci/check-github-settings.mjs` to inspect and report auto-merge/ruleset/branch-protection capability and emit a blocker when unavailable; verify it runs read-only against the repository
- [x] 6.2 Document desired settings, detected Free-plan/private-repo blocker, and the safe fallback path in `docs/ci/github-settings.md`; verify claims match live `gh api` output

## 7. Cloudflare Production Auto-Deployment

- [x] 7.1 Add `version` and `commit` fields to `/api/health` from build-time environment without secrets; verify build + local preview response contains them and unit/E2E checks pass
- [ ] 7.2 Implement `scripts/ci/configure-cloudflare-builds.mjs` (dry-run first) for Workers Builds repository/build/deploy settings using `cf`; verify `--dry-run` output and missing-credential handling
- [x] 7.3 Implement `scripts/ci/verify-production.mjs` with bounded retries, timeouts, service/commit verification and non-destructive smoke checks, plus unit tests; verify `npm run test:unit` passes
- [x] 7.4 Document Workers Builds setup, build/deploy commands, required permissions/secrets, and activation blockers in `docs/ci/cloudflare-deployment.md`; verify documented commands match project scripts

## 8. Post-Deployment Recovery and Rollback

- [x] 8.1 Implement rollback decision logic in `scripts/ci/rollback-engine.mjs` with tests for transient failure, newer successful deployment, DB incompatibility, missing stable version, and no-loop guards; verify `npm run test:unit` passes
- [ ] 8.2 Implement guarded rollback CLI `scripts/ci/rollback.mjs` using `cf workers versions/deployments` with dry-run and blocked-without-credentials behavior; verify help/dry-run execution
- [x] 8.3 Add guarded `production-verify` workflow (`workflow_dispatch` plus `push` gated on `vars.PRODUCTION_URL`) and verify YAML parses and it stays inactive without the variable
- [x] 8.4 Document rollback procedures, safety distinctions, and incident recovery in `docs/ci/rollback.md`; verify it matches `rollback-engine` tests

## 9. Scheduled Maintenance

- [ ] 9.1 Add `.github/workflows/nightly.yml` running the Full CI Suite on a nightly schedule and manual dispatch; verify YAML and local script coverage
- [x] 9.2 Document dependency/security maintenance review and Actions-cost tuning in `docs/ci/maintenance.md`; verify checklist covers advisories, overrides, bundle/build size, and Cloudflare compatibility

## 10. Final Verification, Independent QA, and Delivery

- [ ] 10.1 Run the complete local suite (typecheck, unit, OpenSpec strict, build, bundle dry-run, E2E) and verify all pass
- [ ] 10.2 Run independent QA review of the final diff and security boundaries, fix confirmed issues, and rerun affected gates
- [x] 10.3 Update `README.md`, `AGENTS.md`, and `docs/ci/overview.md` with architecture, permissions, limitations, and troubleshooting; verify links/commands
- [ ] 10.4 Commit on a feature branch, push, open one Pull Request with risk/gates/evidence, monitor CI, self-heal within limits, and merge only if required checks pass for the exact commit (otherwise report blocker)
- [ ] 10.5 Record the task in the ledger and produce the final report with verified/unverified/blocked status

## Workflow follow-up

- Archive this OpenSpec change after the implementation and verification are accepted.
- Sync the resulting capabilities into `openspec/specs/` when archiving.
