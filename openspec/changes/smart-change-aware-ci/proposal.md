# Proposal: Smart change-aware CI and merge result

## Why

The current CI repeats setup across many jobs and gates ordinary application PRs on independent human or AI QA. Its risk levels also over-test unrelated scopes and allow skipped database tests to appear green. Replace those mechanics with deterministic change-impact testing and one stable automated result check.

## What changes

- Select checks from the full base-to-head diff and dependency impact, including renames and deletions.
- Keep CSS and documentation changes out of unrelated database and application suites.
- Replace `quality-gate` with `CI / tests-passed`, which distinguishes pass, fail, not required, blocked, and cancellation/skip outcomes.
- Remove independent QA, QA reviewer allowlists, QA attestations, review-triggered reruns, direct merge scripts, and legacy merge requirements.
- Use GitHub Native Auto-Merge after repository settings require `CI / tests-passed`; after verification, retain only a small trusted exact-head enrollment step that asks GitHub to enable native auto-merge for application PRs.
- Preserve fork, draft, conflict, stale-head, security, Cloudflare deployment, health-check, and rollback protections.

## Impact

Affected: CI workflows and scripts, risk/test documentation, OpenSpec, agent guidance, merge checks, and CI unit tests. No Production deployment, database, credential, DNS, routing, or repository visibility changes are included.
