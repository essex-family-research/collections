# Proposal

> **Policy update:** The independent-QA allowlist, review attestation, review-triggered rerun, and direct merge requirements described in this historical proposal were superseded by `smart-change-aware-ci`. Current merge policy is defined by that change and the current `CI / tests-passed` workflow.

## Why

Collections currently has no CI/CD: no `.github/workflows`, no tests, no risk
assessment, and no automated deployment path. Every change requires the owner to
manually verify, review, merge, and deploy. We want the same autonomous delivery
model the Essex Family Search ecosystem relies on: an agent implements a task,
the repository classifies the risk of the change, runs only the quality gates
that risk requires, opens a Pull Request, heals failing CI, merges when every
required gate passes, and Cloudflare deploys `main` automatically — with
post-deployment verification and safe rollback. Automation must never trade away
security, and must fail closed when the scope of a change is unknown.

## What Changes

- Add a deterministic, content-aware **risk classification engine** that maps a
  git diff to one of four risk levels (Low, Medium, High, Critical) and an
  adaptive set of quality gates. Unknown or ambiguous changes default to the
  Full CI Suite. AI review may raise, never lower, a deterministic level.
- Add an **adaptive test matrix** and the foundation to execute it: Node built-in
  test runner for unit tests, `astro check` for types/Astro, Playwright for
  targeted E2E and visual QA, `openspec validate` for specs, `astro build` and
  `cf build` / `cf deploy --dry-run` for build and Cloudflare bundle validation,
  `npm audit` and lockfile integrity for dependency/security gates.
- Replace the missing CI with `.github/workflows/ci.yml` and a reusable set of
  workflows that classify every Pull Request, run the selected gates, and expose
  one required `tests-passed` status from a fail-closed aggregator that
  distinguishes Passed / Failed / Not Required / Skipped Unexpectedly /
  Cancelled / Timed Out / Blocked.
- Add tooling for **autonomous PR management**: open one PR per task, wait for
  CI with bounded timeouts, collect failing job/step logs for self-healing,
  enforce a maximum of five repair iterations, and merge only the exact commit
  that passed all required checks when the merge candidate is up to date.
- Add **Cloudflare automatic Production deployment** for `main` using Cloudflare
  Workers Builds with the repository's `cf` Build Output, plus post-deployment
  verification of `/api/health` (status, service identity, version/commit when
  available) and a safe application rollback procedure with explicit
  compatibility checks.
- Add a durable **task ledger** and operational documentation (architecture,
  rules, matrix, permissions, secrets, limitations, troubleshooting).
- Harden autonomous merge and recovery: auto-merge **never merges
  delivery-policy PRs** (`.github/**`, `scripts/ci/**`, deploy/config files —
  even all-green, with fail-closed changed-file evidence), requires the
  `TRUSTED_QA_REVIEWERS` allowlist for QA approvals (`michael-ai-agent[bot]`,
  `Keepgoing-30`, `michael-ai-qa[bot]`; self-approval is unconditionally
  blocked — the former interim `- QA-Session: independent` exception was
  removed once the second QA identity was registered), and re-fetches all
  evidence immediately before merging. Rollback `--execute` verifies its target in the
  deployments evidence, supports a `rollback-test`-only test mode, and polls
  `/api/health` after execution without ever looping a second rollback.
- Add a **nightly Full CI** and a weekly maintenance review checklist.
- Record known platform constraints as blockers and verified live state: the
  repository is now public with a `Protect Main Branch` ruleset enforcing PR
  required, the `tests-passed` check, strict up-to-date, squash-only, linear
  history, and no bypass; native GitHub Auto-Merge stays disabled
  (`allow_auto_merge: false`) so automatic merge runs through a default-branch
  `workflow_run` workflow (GitHub does not fire `check_suite` triggers for
  check suites created by GitHub Actions, so `check_suite` could never fire
  on our own CI); the Cloudflare Production Worker `collections` and the
  Workers Builds connection now exist and every merge since PR #5 has
  deployed and been verified live (health `commit=<merge SHA>` + homepage 200
  for `2db939c`, `6507bb1`, `78f0fc6` on 2026-12-29), including a fully
  automated QA-required auto-merge of PR #6 with no human merge click, but
  `PRODUCTION_URL` is still unset (pending Michael — the App gets HTTP 403
  `Resource not accessible by integration` on repository variables) so the
  `production-verify` workflow fails closed on that variable alone, while
  production `/api/health` now reports only the deployed hex SHA or `unknown`
  (the earlier `commit:"main"` defect was diagnosed and the fail-closed fix
  landed in PR #6 — see `docs/ci/cloudflare-deployment.md`). The system must
  not claim blocked or unverified capabilities as active.

## Capabilities

### New Capabilities

- `ci/risk-classification`: Deterministic, content-aware mapping of a change to a
  risk level and required quality gates, including fail-closed defaults and
  tamper detection for delivery-policy files.
- `ci/adaptive-tests-passeds`: Risk-selected quality gates, local pre-PR gates,
  targeted E2E/visual QA selection, artifact reuse, and reporting truthfulness.
- `ci/tests-passed-aggregation`: One required `tests-passed` status that verifies
  classification, matrix execution, and per-job outcomes without treating skips
  as passes.
- `ci/autonomous-pr-delivery`: Autonomous Pull Request lifecycle, bounded
  self-healing of failing CI, exact-commit auto-merge policy, and durable task
  tracking.
- `ci/deployment-and-recovery`: Automatic Production deployment from `main`,
  post-deployment verification, safe rollback/recovery, and scheduled full CI.

### Modified Capabilities

(none — the project has no existing OpenSpec capabilities)

## Impact

- Adds CI/CD workflows under `.github/workflows/` and helper scripts under
  `scripts/ci/`.
- Adds development dependencies for type checking (`@astrojs/check`,
  `typescript`) and browser tests (`playwright`); adds no runtime dependencies.
- Adds `scripts` entries and a small health-endpoint version field (no secrets).
- Adds `tests/`, `playwright.config.*`, CI documentation, and updates
  `AGENTS.md` and `openspec/config.yaml`.
- Requires GitHub repository settings (rulesets/branch protection/auto-merge)
  that are currently unavailable on the Free plan; requires Cloudflare Workers
  Builds provisioning with account credentials not present in the repository.
- Does not modify the other Essex Family Search repositories, does not build an
  Admin Dashboard, and does not implement content ingestion.
