# Autonomous CI workflow

The current delivery path is:

```text
complete PR diff → deterministic impact selection → required automated tests → CI / tests-passed → GitHub Native Auto-Merge → Cloudflare Workers Builds → production health verification
```

Change classification selects the relevant tests; it does not request AI or
human review. Unknown scope expands to the full relevant suite. The
`tests-passed` check fails closed when change detection fails, a required test
fails or is cancelled, a required job is unexpectedly skipped, or required
configuration is missing.

GitHub Native Auto-Merge is enabled with squash merging. `main` requires the
strict `CI / tests-passed` check, pull requests, and no approval count. Force
pushes and branch deletion are disabled. GitHub completes a queued merge only
when current branch protection, check results, draft state, and mergeability
allow it. Fork PRs are not automatically enrolled.

Application PRs need no QA attestation or AI review. Changes to CI, branch
protection, or security controls need owner authorization and automated policy
and security checks. No workflow has permission to bypass branch protection.

Production remains on Cloudflare Workers Builds. GitHub Actions do not deploy
Production. Deployment health verification and rollback safety checks remain
separate from PR validation.
