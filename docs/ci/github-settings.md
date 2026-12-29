# GitHub settings

Desired settings are: protected `main`, required `quality-gate`, up-to-date branches, no force-push/delete, squash merge, automatic branch deletion, and native Auto-Merge with zero human approvals for ordinary changes.

The latest live read-only inspection for `essex-family-research/collections` found:

- **public** repository, default branch `main`;
- squash merge and automatic deletion of merged branches enabled;
- `allow_auto_merge: false` (disabled, not proven unavailable);
- `main` branch protection returned HTTP 404 (**not configured**); rulesets returned HTTP 200 with an empty list (**available, none configured**).

Therefore server-enforced required checks cannot currently be claimed. `scripts/ci/merge-pr.mjs` is a diagnostic guard and **refuses every live merge** until independently enforced branch protection has been verified. Its client-side check of the merge candidate, `quality-gate`, and main/head parents cannot prevent a direct push, a forged check of the same name, or a concurrent update to unprotected `main`. High/Critical PRs require an authenticated GitHub APPROVED review on the exact head commit by a reviewer distinct from the PR author (see `scripts/ci/independent-qa.mjs`); PR-body text alone never satisfies that gate.

With public visibility, the previous private-plan limitation no longer explains the missing protection. Configure PR-only protection for `main`, zero required human approvals for ordinary changes, strict up-to-date checks, `quality-gate` pinned to its verified GitHub Actions app ID, admin enforcement, and blocked force pushes/deletion. Verify negative cases before enabling Auto-Merge or the merge CLI. The read-only inspector now fails closed when any of these fields is missing. No workflow uses `pull_request_target`, and PR workflows have read-only permissions.
