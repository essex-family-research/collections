# GitHub settings

Latest read-only repository API inspection on 2027-01-01:

- Repository visibility: public.
- Default branch: `main`.
- Squash merging: enabled.
- Delete merged branches: enabled.
- Native Auto-Merge: disabled (`allow_auto_merge: false`).
- Rulesets endpoint: empty list.
- Branch protection: not verified; the connected GitHub API did not grant access to that endpoint.

The required settings migration remains outstanding: enable Native Auto-Merge, require pull requests, require `CI / tests-passed`, remove legacy required checks without dropping protection, prevent direct and force pushes to `main`, and keep squash merging and branch cleanup enabled. Do not claim these controls are active until the settings are re-read successfully.

Until the repository settings confirm Native Auto-Merge and the required check, `.github/workflows/auto-merge.yml` remains in place. It must reject fork PRs, drafts, conflicts, stale heads, and any head without successful `CI / tests-passed`. Remove the custom workflow only after native auto-merge behavior is verified on an eligible trusted PR.

Application PRs do not require independent AI QA or a PR-body attestation. Delivery-policy changes are Critical and require owner authorization with automated policy/security validation. They must not weaken branch protection or bypass checks.

Production deploys remain owned by Cloudflare Workers Builds. Preserve the existing production health verification and guarded rollback procedures.
