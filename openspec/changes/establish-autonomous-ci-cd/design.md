# Design

> **Policy update:** Sections describing mandatory independent QA, authenticated reviewer allowlists, review-triggered CI, `merge-pr.mjs`, or direct merging record the former design and are superseded by `smart-change-aware-ci`. Current normative behavior uses `CI / tests-passed` and GitHub Native Auto-Merge.

## Context

See `proposal.md` for motivation. Audit findings that shape the design:

- **Runtime/toolchain:** Node 22.24.0, npm 10.9.9, Astro 7.5.4,
  `@astrojs/cloudflare` 15.0.1, and the unified `cf` 1.4.0 CLI (no Wrangler in
  the project). `cloudflare.config.ts` declares Worker `collections` with an
  `ASSETS` binding and observability enabled. `npm run build` (Astro) emits the
  Cloudflare Build Output at `.cloudflare/output/v1`; `cf deploy --prebuilt
  --dry-run` validates the bundle locally without credentials.
- **Repository:** `essex-family-research/collections`, private, default branch
  `main`, currently no `.github/`, no tests, no devDependencies. `npm audit`
  reports 0 vulnerabilities. `package.json` keeps temporary `overrides` for
  `css-select`, `css-what`, `domutils`; `sharp`-related optional WASM packages
  show as extraneous. Neither is changed by this design.
- **Health endpoint:** `src/pages/api/health.ts` is on-demand (`prerender =
  false`) and returns `{status, service: "collections", timestamp}`.
- **Adapter side effects:** the Cloudflare adapter auto-enables Cloudflare
  Images (`IMAGES`) and KV sessions (`SESSION`) bindings for production. The
  adapter accepts `imageService` and `sessionKVBindingName` options; no change
  is made here without compatibility testing (see Risks).
- **Sibling conventions (read-only):** Platform and Studio use pnpm, GitHub
  Actions CI with `permissions: contents: read`, preview-only Wrangler deploys,
  and `AGENTS.md` rules. Collections is npm-based and uses `cf`, so conventions
  are adapted rather than copied.
- **Platform limits (verified):** the `essex-family-research` org is on the
  GitHub **Free** plan and the repository is **private**. GitHub returns HTTP
  403 for branch protection and repository rulesets; `allow_auto_merge` is
  `false` and cannot be enabled. No repository secrets/variables, no workflows,
  no environments exist. Local `cf auth list` is empty, so no Cloudflare account
  or Production Worker is reachable from this environment.

## Goals / Non-Goals

**Goals:**

- Deterministic, testable risk classification and adaptive gate selection.
- One always-present, fail-closed `tests-passed` status per Pull Request.
- Local quality gates and helper tooling that an agent can run end to end.
- Automatic Production deployment through exactly one Cloudflare mechanism,
  with bounded post-deployment verification and guarded rollback.
- Durable task tracking and clear documentation of permissions, secrets,
  limitations, and blockers.

**Non-Goals:**

- Modifying `static-pages`, `platform`, `studio`, or shared Better Auth.
- Creating an Admin Dashboard or any content-ingestion pipeline.
- Creating paid Cloudflare resources, Workers, or credentials.
- Claiming server-side protections exist when the GitHub plan cannot provide
  them.

## Decisions

### 1. Deterministic risk engine, content-signature based

- Implement `scripts/ci/risk-engine.mjs` (pure rules + matrix) and
  `scripts/ci/classify-risk.mjs` (git diff I/O). No dependencies, so CI and
  local runs behave identically.
- Classify by path rules **and** content patterns (e.g. `authorization`,
  `isAllowed`, `getSession`, `R2`, `neon`, `SELECT`/`INSERT`, `verifyToken`) so
  a one-line authorization change is Critical/High even if the path is a
  component. Path categories map to minimum levels:
  - Critical: `.github/workflows/**`, `scripts/ci/**`, `openspec/config.yaml`,
    `cloudflare.config.ts`, `astro.config.*`, `wrangler*`, secrets/credentials
    files, migrations, and any file matching policy/rollback/merge rules.
  - High: `src/pages/api/**`, `src/middleware.*`, `src/lib/**` server code,
    files referencing Neon/R2/Better Auth/authorization, `package.json`,
    `package-lock.json`, `tsconfig.json`, dependency/tooling config.
  - Medium: `.ts`/`.js`/`.tsx`/`.vue`/`.svelte` in `src/components`,
    `src/scripts`, `src/layouts`, viewer/search/filter/pagination code, any
    client script.
  - Low: CSS-only or purely presentational markup changes where the diff adds no
    script/`is:` client directive/server logic and no excluded category.
- Unknown or unmatched files (including binary or new extension) force
  **Critical** and the Full CI Suite (fail-closed). An AI assessment may only
  escalate via an explicit override input that the engine clamps with `max()`.
- Renames and copies classify **both** paths: `parseUnifiedDiff` routes the
  old path (`rename from`/`copy from`, or the `---` header — including
  content-identical renames that carry no `---`/`+++` lines at all) through
  the same path rules as the new path, so moving a Critical file *away*
  (e.g. `.github/workflows/ci.yml` → `docs/`) still classifies Critical +
  independent QA.
- Output is a stable JSON document:
  `{schema, base, head, riskLevel, reasons[], files[], gates{...}}`. The gates
  object is the single source of truth for CI job conditions and aggregation.

### 2. Test stack: built-ins first, one framework per layer

- **Unit tests:** Node 22 built-in `node --test` with native TS type-stripping.
  Avoids Vitest and extra runtime dependencies; tests live in `tests/unit/*.test.mjs`
  (or `.test.ts` with plain erasable syntax).
- **Type/Astro check:** `@astrojs/check` (with `typescript`) via
  `npm run typecheck` (`astro check`).
- **E2E and visual QA:** Playwright (`playwright` devDependency) driving a
  production build served by `astro preview`; tests under `tests/e2e/`.
  Playwright is the only browser framework; no second E2E runner is added.
- **OpenSpec:** `openspec validate --all --strict` (global CLI 2.4.1) as a gate.
- **Build/bundle:** `npm run build` followed by `npx cf deploy --prebuilt
  --dry-run` (reuses Build Output; no duplicate build).
- **Dependency/security:** `npm ci --ignore-scripts`? No — install scripts are
  needed for Astro/Vite native packages, so `npm ci`; integrity via
  `npm ci --dry-run`/lockfile check and `npm audit --audit-level=high`.

Alternatives considered: Vitest (rejected: duplicates Node test runner and adds
dependencies), Wrangler-based dry-run (rejected: project uses `cf` Build
Output).

### 3. Single adaptive CI workflow with an always-on aggregator

- `.github/workflows/ci.yml` triggers on `pull_request` to `main` plus
  `workflow_dispatch`; **no path filters**, so required checks are always
  created for every PR including CSS/docs.
- Jobs: `classify`, `dependency-integrity`, `security-audit`, `typecheck`,
  `unit-tests`, `openspec-validation`, `build`, `cloudflare-bundle`,
  `e2e`, `integration-tests`, `security-review`, `independent-qa`, and
  `tests-passed`.
- `classify` checks out full history (`fetch-depth: 0`), computes
  `merge-base(origin/<base>, HEAD)`, runs the classifier, uploads
  `risk.json` artifact, and exposes gate booleans as job outputs.
- Each gate job has `if: needs.classify.outputs.<gate> == 'true'` (plus
  `always()` where failure reporting matters), a timeout, `contents: read` only,
  `persist-credentials: false`, pinned action SHAs, and `npm ci` with cache.
- `build` produces `dist/` and `.cloudflare/output` and uploads them as
  artifacts. `e2e` and `cloudflare-bundle` download the build artifact instead
  of rebuilding, satisfying artifact reuse (no duplicate production build).
- `e2e` starts `astro preview` (or Playwright `webServer`) against the built
  output and runs `tests/e2e` filtered by affected page/feature selectors.
- `tests-passed` has `needs: [all]` and `if: always()`. It downloads the
  classification artifact, receives the `needs` result as JSON, and invokes
  `scripts/ci/aggregate-test-results.mjs`. The script is a pure decision
  function (unit-tested) that checks every required gate is `success` and every
  non-required gate is `skipped`/`success` as legitimate; any `failure`,
  `cancelled`, `timed_out`, missing output, or unexpected `skipped` fails.
- Concurrency: `group: ci-${{ github.event.pull_request.number || github.ref }}`,
  `cancel-in-progress: true` for PRs. Each PR evaluation is tied to the head SHA;
  the merge script requires the `tests-passed` check on the exact head SHA and an
  up-to-date base.
- Security: no `pull_request_target`, no production credentials, minimal
  `permissions: contents: read`, actions pinned to immutable commit SHAs.

### 4. Tamper resistance within platform limits

- Protected policy files (workflows, `scripts/ci/**`, `openspec/config.yaml`,
  merge/rollback scripts) always classify Critical and require the
  `security-review` and `independent-qa` jobs.
- The aggregator validates that the risk/matrix comes from the checked-out
  classifier result, recomputes required gates from the classifier rules, and
  fails if the matrix in a PR claims fewer gates than the deterministic rules.
- A policy digest manifest (`.github/ci/policy-manifest.json`) records SHA-256
  hashes of policy files; `scripts/ci/policy-integrity.mjs` reports any drift.
  Changing the manifest itself is also Critical.

**Hard limitation (updated with verified live state):** the repository is now
public and a ruleset named `Protect Main Branch` is active on `main` (PR
required, required check `tests-passed` from GitHub Actions, strict
up-to-date, squash-only, linear history, no bypass list), so server-side
enforcement of the required check exists. Native GitHub Auto-Merge remains
disabled (`allow_auto_merge: false`) and can only be enabled by the owner;
automatic merge therefore runs through the default-branch `workflow_run`
workflow (Decision 9) instead of the platform toggle. (`check_suite` cannot
be the trigger: GitHub does not fire `check_suite` events for check suites
created by GitHub Actions, so it would never fire after our own CI.) Client-side checks of
the exact merge candidate remain useful diagnostics, not a replacement for
server enforcement; Critical changes additionally require authenticated
independent QA.

### 5. Cloudflare Production deployment via Workers Builds (single mechanism)

- Use Cloudflare Workers Builds GitHub integration as the only Production
  deployment mechanism; GitHub Actions never deploys Production and holds no
  Production credentials.
- Build command: `PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build`
  (Workers Builds injects `WORKERS_CI_COMMIT_SHA`); this produces
  `.cloudflare/output/v1`. **Observed deviation (2026-12-29):** the first
  production deploy's `/api/health` reported `commit:"main"`, so the build
  container's `PUBLIC_COMMIT_SHA` was `main`, not the injected SHA — either
  `$WORKERS_CI_COMMIT_SHA` expanded to `main` in that build or the
  dashboard's effective command/variables drift from this design; unverified
  while the Builds API returns 403 (owner must confirm in Worker → Settings
  → Build). Diagnosis + planned fix: `docs/ci/cloudflare-deployment.md`.
- Deploy command: `npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"`.
- Provisioning is a separate, explicit command documented in
  `docs/ci/cloudflare-deployment.md`, implemented by
  `scripts/ci/configure-cloudflare-builds.mjs` (`--dry-run` first). It requires
  a Cloudflare API token and the GitHub repository connection. **Status
  (2026-12-29):** the Worker `collections` and the GitHub repository
  connection exist — every merge since PR #5 has deployed and been verified
  live (health `commit=<merge SHA>` + homepage 200 for `2db939c`, `6507bb1`,
  and `78f0fc6`; first deploy version `dd27b417-d0b1-44d0-b22b-33dce9c1934e`),
  including a fully automated QA-required auto-merge of PR #6 with no human
  merge click (`docs/ci/auto-merge-proof.md`); `PRODUCTION_URL` remains unset
  (pending Michael) so the `production-verify` workflow is not yet active
  (it fails closed on the variable alone; the App gets HTTP 403 on
  repository variables). The script
  refuses to overwrite an unrelated active Worker and never creates paid
  resources.
- No Preview Worker is created by default. Previews use Workers Builds preview
  capabilities only when a High/Critical change needs Cloudflare runtime
  testing; they must not have Production routes/domains/credentials.

### 6. Post-deployment verification and rollback

- `src/pages/api/health.ts` gains `version` (package version fallback) and
  `commit` (build-time `PUBLIC_COMMIT_SHA`, fallback `unknown`). No secrets.
- `scripts/ci/verify-production.mjs` fetches `<url>/api/health` with bounded
  retries/timeouts, checks HTTP 200, `status: "ok"`, `service: "collections"`,
  and—when `--expected-sha` is given—that `commit` matches. Optional smoke
  checks (homepage 200) are non-destructive.
- `scripts/ci/rollback.mjs` implements guarded application rollback using
  `cf workers versions list` / `cf workers deployments list` / `cf workers
  deployments create` against a recorded previous stable version; it refuses
  when a newer successful deployment exists, when a single transient failure is
  the only evidence, when a DB-compatibility marker says the schema changed
  incompatibly, or when no stable version exists. Pure decision logic lives in
  `scripts/ci/rollback-engine.mjs` and is unit-tested; the CLI requires
  Cloudflare credentials (absent → reports blocker). Before any POST the CLI
  additionally verifies **target evidence** (`evaluateRollbackTarget`: the
  stable version id exists in the deployments/versions list AND the active
  deployment equals the failed ref) and enforces a **test-mode guard**: a
  `CF_WORKER_NAME` different from the declared Worker requires
  `ROLLBACK_TEST_MODE=true` and a worker name containing `rollback-test`.
  After a successful POST, when `PRODUCTION_URL` is set, `/api/health` is
  polled with bounded attempts until `commit` equals the stable sha
  (`verifyRollbackHealth`, injectable fetch — unit-tested); verification
  failure exits 1 with a no-rerun instruction (loop guard), and an unset
  `PRODUCTION_URL` reports `verified: null` (unverified, not a pass).
  Database recovery is explicitly out of automatic scope and never
  deletes/overwrites data.
- Rollback does not loop: an incident record in the ledger prevents more than
  one automatic rollback per deployment SHA.

### 7. Muse orchestration, self-healing, and task ledger

- No new always-running service. GitHub Actions cannot call Muse unless an
  integration exists (none verified), so Muse polls via `gh` using
  `scripts/ci/wait-for-checks.mjs` and `scripts/ci/collect-failure.mjs`.
- Self-healing loop is agent-driven: read failing workflow/job/step and logs,
  classify root cause, fix on the same PR branch, rerun local gates, push,
  re-poll. Hard limit: 5 rounds per task, stored in the ledger.
- The ledger is a local JSON file at `.muse/task-ledger.json` (gitignored),
  written atomically by `scripts/ci/task-ledger.mjs`, with the fields the spec
  requires and no secrets. It survives agent restarts and is the resume point.
- `scripts/ci/merge-pr.mjs` performs gated merging: verifies PR open, base
  `main`, exact head SHA, successful `tests-passed` and all required checks for
  that SHA, `mergeStateStatus` clean/up-to-date (rejects stale base), no
  conflicts, classification present, and Critical-change independent QA evidence
  before calling `gh pr merge --squash --match-head-commit <sha>`. It uses
  `--auto` only if the repository supports auto-merge (detected via API);
  otherwise it merges directly after verification and records the limitation.

### 8. Scheduled full CI and maintenance

- `.github/workflows/nightly.yml` on a nightly cron (`workflow_dispatch` too)
  runs the Full CI Suite (security audit, dependency integrity, typecheck, all
  unit tests, OpenSpec strict validation, build, bundle validation, integration,
  E2E). It uses the same scripts/workflow definitions to avoid drift.
### 9. Workflow-run auto-merge and review-triggered CI (native auto-merge off)

- `allow_auto_merge` is false, so the platform toggle is unavailable without
  an owner change. Automatic merge instead runs in
  `.github/workflows/auto-merge.yml`, triggered only by
  `workflow_run`/`completed` for the `CI` workflow — NOT `check_suite`:
  GitHub does not fire `check_suite` triggers for check suites created by
  GitHub Actions, so a `check_suite` trigger would never fire after our own
  CI finished. The script first validates the payload fail-closed (run
  conclusion `success`, event `pull_request`/`pull_request_review`, path
  `.github/workflows/ci.yml`, non-empty `head_sha`, and
  `head_repository.id` == `repository.id` — fork runs are blocked before any
  API read), and resolves candidate PRs from `workflow_run.pull_requests`
  with an open-PR head-SHA lookup fallback (the list is frequently empty).
  GitHub executes that workflow from the default
  branch, it checks out the default branch with `persist-credentials: false`,
  and it never executes pull-request code.
- `scripts/ci/auto-merge.mjs` exposes a pure `evaluateAutoMerge(input)` plus a
  CLI. All guards fail closed: open/non-draft/base-`main` PR, head repository
  identical to the repository (forks NEVER merge), author in
  `TRUSTED_AUTHORS` (case-insensitive), **no delivery-policy path in
  `input.changedFiles`** (`DELIVERY_POLICY_PATTERNS`: `.github/**`,
  `scripts/ci/**`, `openspec/config.yaml`, `cloudflare.config.ts/js/mjs`,
  `astro.config.mjs/ts`, `wrangler*.{toml,json,jsonc}`; missing file evidence
  fails closed, and the CLI paginates the PR files API up to 300 paths —
  over-limit or fetch failure blocks — collecting each file's
  `previous_filename` so renaming a policy file away still blocks), the
  trusted GitHub Actions `tests-passed` check-run (app slug
  `github-actions` or app id 15368) completed successfully on the exact head
  SHA, `mergeable_state=clean` with `mergeable` strictly `true` (`null`,
  `false`, or absent fail closed), and — when the
  classifier required independent QA (derived from the `independent-qa`
  check-run) — the latest decisive review per reviewer is APPROVED on that
  exact SHA by a reviewer in `TRUSTED_QA_REVIEWERS` (`michael-ai-agent[bot]`,
  `Keepgoing-30`, `michael-ai-qa[bot]`) and distinct from the author —
  self-approval is blocked unconditionally (the former interim exception,
  author == reviewer == `michael-ai-agent[bot]` with
  `- QA-Session: independent` in the attestation, was removed once the second
  QA identity joined the allowlist) — read across **all review
  pages** via the shared bounded `collectPages` helper (`scripts/ci/paginate.mjs`,
  fail-closed cap). Empirical verification (2026-12-28): PR #1's
  check-runs are attached to its exact head SHA `a1e1fc2` (32 check-runs
  including `tests-passed`), confirming the exact-head-SHA lookup is the
  correct anchor. Freshness: the CLI re-fetches the PR, check-runs, reviews,
  and files immediately before the merge call and re-runs the whole decision;
  a head moved since the `workflow_run` payload, a `mergeable` value other than
  `true`, or any drift
  skips (exit 0). Merge is squash-only via `PUT /pulls/{n}/merge` guarded with
  the exact `sha`, with an explicit `commit_title`/`commit_message` built ONLY
  from the PR number and head SHA (no author-controlled text or trailers reach
  the merge commit), then the `production-verify` workflow is dispatched with
  the merge SHA (a dispatch failure is an ALERT in the output and a nonzero
  exit code — the merge itself stands and is never silently downgraded to a
  warning). The gate check-run additionally carries workflow-path provenance
  when its `details_url` resolves a workflow run: the path must be
  `.github/workflows/ci.yml`, and an unreadable run fails closed; without a
  resolvable run id the enforced minimum is the app allowlist + exact success
  + latest-id. Exit 0 = merged or
  correctly skipped; exit 1 = API/usage error or a post-merge dispatch
  failure. Delivery-policy PRs (including
  this bootstrap change) are never auto-merged: PR #1's merge is the
  owner-authorized exception executed by the agent via `merge-pr.mjs`.
- CI gains a `pull_request_review` trigger (submitted/dismissed — `edited` was
  dropped so body edits do not re-trigger CI) so
  approvals and dismissals re-run the independent QA gate; those events are
  guarded to PRs targeting `main` at job level and classify adaptively (never
  `--all-gates`). The `independent-qa` job gains `pull-requests: read` and a
  `GITHUB_TOKEN` for the reviews API. Note GitHub's token rule: a run started
  with the workflow `GITHUB_TOKEN` cannot trigger further runs (except
  `workflow_dispatch`/`repository_dispatch`); GitHub App token submissions do.
- The workflow activates only after it exists on the default branch (i.e.,
  after the PR introducing it merges); until then auto-merge is inert.

## Risks / Trade-offs

- **Native Auto-Merge disabled (`allow_auto_merge: false`)** → Automatic merge
  depends on the default-branch `workflow_run` workflow instead of the platform
  toggle; mitigate with the fail-closed `auto-merge.mjs` guards, unit tests,
  and the server-enforced `tests-passed` ruleset check. Enabling the native
  toggle is an owner decision, not requested.
- **No Cloudflare credentials or Production Worker verified** → Deployment,
  verification, and rollback cannot be activated or verified; mitigate by
  shipping configuration, provisioning/verification/rollback scripts with
  dry-run and unit tests, and marking these items Blocked. The rollback
  `--execute` deployments-API shape is explicitly unverified and fails closed.
- **Adapter auto-enables `IMAGES` and `SESSION` KV bindings** → Possibly
  unnecessary Cloudflare services; mitigate by documenting as technical debt
  and leaving config unchanged until an official-option change is tested.
- **CI minutes cost** → Nightly Full CI and E2E consume minutes on the public
  repo's Free plan (public repos: unlimited Actions minutes); mitigate with
  concurrency cancellation, artifact reuse, targeted E2E, and documented
  tuning.
- **Playwright browser download size/time** → Cache browsers in CI and install
  only Chromium; keep E2E targeted.
- **Node type-stripping limitations** (no enums/namespaces/parameter
  properties) → Keep unit tests to erasable TS/JS syntax; no build step for
  tests.
- **Temporary `overrides` and extraneous sharp WASM packages** → Do not run
  `npm audit fix --force`, do not delete lockfile entries or manually remove
  `node_modules` packages; revisit when upstream patches exist.
- **Workflow edits inside a PR** → A PR could edit the workflow that evaluates
  it (pull_request events run the PR's own workflow); mitigate with Critical
  classification, policy manifest, independent QA, and merge refusal for
  Critical changes without evidence. The auto-merge decision itself is
  anchored on the default-branch `workflow_run` workflow, which GitHub never
  runs from PR code, and auto-merge additionally refuses any PR touching a
  delivery-policy path (`DELIVERY_POLICY_PATTERNS`), even all-green.
- **Single QA identity (interim self-approval exception) — RESOLVED 2026-12-29**
  → While only one QA identity existed, bot-authored High/Critical PRs relied
  on the documented `- QA-Session: independent` exception, so author and
  reviewer could be the same identity. That residual risk is **closed**: the
  second QA GitHub App **Michael-AI-QA** (app id `6445429`, slug
  `michael-ai-qa`, bot `michael-ai-qa[bot]`, perms
  contents:read/metadata:read/pull_requests:write, selected repo =
  `collections` only) was registered, added to `TRUSTED_QA_REVIEWERS`, and
  the exception was removed — author != reviewer is now unconditional in both
  `evaluateIndependentQa` and `evaluateAutoMerge`, with unit tests covering
  QA-bot exact-SHA approval passing and self-approval/untrusted/stale-SHA
  failing. `michael-ai-agent[bot]` remains trusted because it can never
  approve its own PRs under that rule (GitHub also rejects self-approval with
  HTTP 422). **Verified live (2026-12-29):** QA-bot exact-SHA approvals on
  PR #4 and PR #6 exercise the gate, and PR #6's approval drove the auto-merge
  all the way to the squash merge (`78f0fc6`, run 52488678407) with no human
  merge click (`docs/ci/auto-merge-proof.md`). Still unverified: any live
  external/fork PR reaching these guards (no fork test was performed).
- **Cloudflare deploy race** → Workers Builds handles per-Worker build ordering;
  verification checks the deployed commit and refuses to declare success if a
  newer commit is expected.

## Migration Plan

1. Land the OpenSpec change and CI/testing foundation with no Production impact.
2. Enable local gates + CI on Pull Requests; verify with fixtures and a test PR.
3. Enable auto-merge only for eligible changes once GitHub plan/settings allow;
   otherwise use the gated merge script and report the blocker.
4. Configure Cloudflare Workers Builds against the confirmed `collections`
   Worker and repository; verify build/deploy commands locally first
   (`cf build`, `cf deploy --prebuilt --dry-run`).
5. Activate post-deployment verification against the Production URL; activate
   rollback with a recorded stable version.
6. Roll back any step by reverting the corresponding workflow/script commit;
   Production rollback uses the guarded Cloudflare version/deployment procedure.

## Open Questions

- Which Cloudflare account/API token owns the Production `collections` Worker,
  and what Production URL/domain should verification target? (Blocks
  activation, not design.)
- Should Collections disable the adapter's automatic Cloudflare Images and KV
  sessions bindings? (Requires official option confirmation and compatibility
  testing.)
- Will the owner upgrade the GitHub plan or make the repository public to
  enable rulesets/branch protection/auto-merge? (Blocks server-side
  enforcement.)
