## Engineering Standards and Shared Design System pin

- Canonical Engineering Standards **v1.0.0** and Shared Design System
  **v1.0.0** are pinned in [`docs/design-system-pin.md`](docs/design-system-pin.md),
  with generated artifacts under `src/generated/design-system/`,
  `design-system.lock.json` and `scripts/check-design-system.mjs`.
- Run `npm run design-system:check` before pushing. CI also verifies the pin
  against the official release manifest. Never edit generated artifacts or the
  lock by hand; update through the canonical `essexfr-design-system` export
  process in a separate PR.
- Phase 1 pins/checks only: no Maps/Wills UI is switched to shared
  Menubar/Footer or editorial CSS until owner-approved Phase 2+.

## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/guides/components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)

## Autonomous CI/CD rules

Collections uses a risk-adaptive, self-healing delivery pipeline. Full details live in
`docs/ci/overview.md` and the OpenSpec capabilities under `openspec/specs/ci/`.

### Risk classification and testing

- Classify every change from the actual git diff with
  `node scripts/ci/classify-risk.mjs --base origin/main --head HEAD` (or `npm run ci:classify`).
  Never rely on PR labels, commit messages, or an agent's self-assessment.
- Deterministic rules set the floor risk level. AI review may raise the level, never lower it.
  Unknown or unmatched scope defaults to Critical + the Full CI Suite.
- Run only the gates the selected risk requires, but never skip a required gate to save time.
  The risk-to-gate matrix is defined in `scripts/ci/risk-engine.mjs` and documented in
  `docs/ci/risk-classification.md`.
- Local gates before opening a Pull Request:
  `npm run typecheck`, `npm run test:unit`, `npm run openspec:validate`, `npm run build`,
  `npm run bundle:validate`, and the targeted `npm run test:e2e -- <selector>` when applicable.
- Report a gate as passed only if it actually executed successfully.

### Pull requests, self-healing, and merge

- One Pull Request per task. Never push directly to `main`; never force-push; never use
  admin bypass to skip checks.
- Do not ask the owner to manually review, merge, or deploy ordinary changes that pass all
  required quality gates.
- Auto-merge automation (`.github/workflows/auto-merge.yml` +
  `scripts/ci/auto-merge.mjs`, triggered by `workflow_run` on a completed `CI`
  run — GitHub does not fire `check_suite` triggers for suites created by
  GitHub Actions, so `check_suite` could never fire on our own CI) is
  fail-closed: the script first validates the triggering payload (run
  conclusion `success`, event `pull_request`/`pull_request_review`, path
  `.github/workflows/ci.yml`, `head_sha` present, `head_repository.id` equal
  to `repository.id` — fork runs blocked), then external/fork PRs are NEVER
  auto-merged; only PRs from `TRUSTED_AUTHORS` targeting `main`, non-draft,
  with `mergeable_state=clean` and `mergeable` strictly `true` (null, false,
  or absent block) and the trusted
  `quality-gate` check-run successful on the exact head SHA may merge. PR,
  check-runs, reviews, and changed files are re-fetched immediately before
  the merge call; any drift (moved head, `mergeable` not `true`) skips. The
  squash `commit_title`/`commit_message` are built only from the PR number
  and head SHA (no author-controlled text or trailers); a failed post-merge
  `production-verify` dispatch alerts and exits nonzero without unmerging.
- **Critical delivery-policy PRs are NEVER auto-merged**, even when all
  checks are green: any change touching `.github/**`, `scripts/ci/**`,
  `openspec/config.yaml`, `cloudflare.config.ts/js/mjs`, `astro.config.mjs/ts`,
  or `wrangler*.{toml,json,jsonc}` in any directory — including *renames* of those files, since
  the changed-file evidence carries each file's `previous_filename`
  (fail-closed if the changed-file list is unverifiable or exceeds 300 files)
  must go through the owner-authorized manual merge with Critical review and
  independent QA. The bootstrap PR #1 merge is that documented owner-authorized
  exception, executed by the agent — not by the auto-merge workflow.
- When the classifier requires independent QA, auto-merge additionally demands
  an authenticated APPROVED review on that exact head SHA by a reviewer in
  `TRUSTED_QA_REVIEWERS` (`michael-ai-agent[bot]`, `Keepgoing-30`,
  `michael-ai-qa[bot]`) other than the author; dismissed or changes-requested
  reviews revoke approval, approvals on older SHAs never count, and approvers
  outside the allowlist never count even if named in the PR body.
  **Self-approval is blocked unconditionally (author != reviewer, no
  exception).** The former interim self-approval exception
  (`- QA-Session: independent`) was removed once the second QA identity
  `michael-ai-qa[bot]` (Michael-AI-QA GitHub App, app id 6445429, slug
  `michael-ai-qa`, permissions contents:read/metadata:read/pull_requests:write,
  installed on `collections` only) joined the allowlist, so bot-authored PRs
  now get QA from a reviewer that is never their author. `michael-ai-agent[bot]`
  remains trusted because the author != reviewer rule (plus GitHub's own
  HTTP 422 "Can not approve your own pull request") means it can never approve
  its own PRs — it only counts on PRs authored by others
  (see `docs/ci/github-settings.md`).
- CI also reruns on submitted/dismissed `pull_request_review` events so
  an approval or dismissal re-evaluates the gate (`edited` was dropped: body
  edits must not re-trigger CI); a review submitted with the
  GitHub App token triggers workflows, while one submitted with a workflow's
  `GITHUB_TOKEN` does not (except `workflow_dispatch`/`repository_dispatch`).
- If CI fails, repair the root cause on the same Pull Request branch. Do not close and
  recreate the Pull Request. Hard limit: 5 self-healing rounds per task, then report a block.
- Never delete tests or assertions, disable workflows, weaken security, lower the risk
  level, or blindly rerun CI to hide a real failure.
- Merge only the exact commit whose required checks (including `quality-gate`) passed and
  which is up to date with `main`. Use `scripts/ci/merge-pr.mjs`; it enforces these guards.
- Record task progress with `scripts/ci/task-ledger.mjs` (local `.muse/task-ledger.json`,
  gitignored). Never store secrets in the ledger.

### Security boundaries

- Never commit secrets or print them in logs. Never use Production credentials in
  Pull Request workflows. Never use `pull_request_target` for untrusted PR code.
- Never modify `.github/workflows/**`, `scripts/ci/**`, `openspec/config.yaml`, branch
  protection, rulesets, deployment permissions, secrets handling, auto-merge, or rollback
  mechanisms without a Critical-risk review and independent QA.
- Do not auto-merge Critical delivery-policy changes. Do not rotate or create credentials,
  create paid resources, delete historical documents, run destructive database migrations,
  or change document access permissions without explicit owner approval.
- Do not modify `static-pages`, `platform`, or `studio` from this repository.

### OpenSpec usage

- New features, behavior changes, API contracts, database schema, authentication, security,
  or architecture changes require an OpenSpec change with proposal, specs, design, and tasks.
- Small frontend-only edits that do not change behavior or any specified requirement do not
  require a new OpenSpec change.
- Validate with `openspec validate --all --strict` before opening a Pull Request.

### Deployment and verification

- Production deployment is handled only by Cloudflare Workers Builds after merge to `main`;
  GitHub Actions must not deploy Production.
- Deployment verification uses `scripts/ci/verify-production.mjs` against `/api/health`
  (non-destructive, bounded retries). Do not claim completion from green CI alone.
- Rollback uses `scripts/ci/rollback.mjs` only when its safety guards pass. Never roll back
  for a transient error, over a newer successful deployment, or over an incompatible
  database schema. Application rollback is separate from database/content recovery.
  `--execute` additionally requires verified target evidence (stable version present in
  the deployments list, active deployment = failed ref) and, after a successful POST with
  `PRODUCTION_URL` set, a passing bounded `/api/health` commit check — verification failure
  exits 1 and must NEVER be retried by running rollback again (loop guard). Testing the
  `--execute` path against a non-production Worker requires `ROLLBACK_TEST_MODE=true` and a
  worker name containing `rollback-test`; never point `--execute` at `collections` without an
  owner-approved incident. Never run `--execute` from an agent proactively — dry-run only.
