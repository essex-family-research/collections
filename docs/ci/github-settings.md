# GitHub settings

Repository settings verified on 2027-01-01:

- Repository visibility: public.
- Default branch: `main`.
- Squash merging: enabled.
- Delete merged branches: enabled.
- Native Auto-Merge: enabled (`allow_auto_merge: true`) and squash merge is supported.
- Rulesets endpoint: empty list.
- `main` protection: strict required status check `CI / tests-passed` (GitHub Actions app); pull requests required; zero approval reviews; admin enforcement enabled; force pushes and branch deletion disabled.

GitHub Native Auto-Merge was verified on PRs #21, #20, #22, and #23. `CI / tests-passed` is the sole required status check. Merged branches are deleted automatically.

The legacy `.github/workflows/auto-merge.yml` and its custom scripts have not yet been retired. Native Auto-Merge is active and verified; keep the legacy workflow's fork, draft, conflict, stale-head, and exact-check guards until a follow-up safely removes its direct merge path and preserves trusted-PR enrollment behavior.

Application PRs do not require independent AI QA or a PR-body attestation. Delivery-policy changes are Critical and require owner authorization with automated policy/security validation. They must not weaken branch protection or bypass checks.

Production deploys remain owned by Cloudflare Workers Builds. Preserve the existing production health verification and guarded rollback procedures.
