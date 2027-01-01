# GitHub settings

Repository settings verified on 2027-01-01:

- Repository visibility: public.
- Default branch: `main`.
- Squash merging: enabled.
- Delete merged branches: enabled.
- Native Auto-Merge: enabled (`allow_auto_merge: true`) and squash merge is supported.
- Rulesets endpoint: empty list.
- `main` protection: strict required status check `CI / tests-passed` (GitHub Actions app); pull requests required; zero approval reviews; admin enforcement enabled; force pushes and branch deletion disabled.

GitHub Native Auto-Merge was verified on PRs #21, #20, #22, #23, #15, #19, and #24. `CI / tests-passed` is the sole required status check. Merged branches are deleted automatically.

The direct merge workflow and its review-enforcement scripts were removed after Native Auto-Merge was verified. A small `workflow_run` job only enables GitHub Native Auto-Merge for trusted, same-repository, exact-head application PRs after successful CI. It never calls a direct merge API. GitHub rechecks the current branch protection, required test result, draft state, and mergeability before a queued auto-merge completes. Fork PRs and delivery-policy changes are not automatically enrolled.

Application PRs do not require AI review or a PR-body attestation. Delivery-policy changes require owner authorization and automated policy/security validation. They must not weaken branch protection or bypass checks.

Production deploys remain owned by Cloudflare Workers Builds. Preserve the existing production health verification and guarded rollback procedures.
