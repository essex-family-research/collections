# Design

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
- One always-present, fail-closed `quality-gate` status per Pull Request.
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
  `quality-gate`.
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
- `quality-gate` has `needs: [all]` and `if: always()`. It downloads the
  classification artifact, receives the `needs` result as JSON, and invokes
  `scripts/ci/aggregate-quality-gate.mjs`. The script is a pure decision
  function (unit-tested) that checks every required gate is `success` and every
  non-required gate is `skipped`/`success` as legitimate; any `failure`,
  `cancelled`, `timed_out`, missing output, or unexpected `skipped` fails.
- Concurrency: `group: ci-${{ github.event.pull_request.number || github.ref }}`,
  `cancel-in-progress: true` for PRs. Each PR evaluation is tied to the head SHA;
  the merge script requires the `quality-gate` check on the exact head SHA and an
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

**Hard limitation:** with no branch protection/rulesets/required checks (Free
plan, private repo), GitHub cannot enforce that `quality-gate` is required or
that direct pushes/ruleset edits are impossible for an admin-level token. This
cannot be solved in-repo. The merge tooling therefore refuses every live merge
until independently enforced PR-only merges and trusted required checks are
verified. Client-side checks of the exact merge candidate are useful diagnostics,
not a replacement for server enforcement; Critical changes additionally require
authenticated independent QA. An eligible GitHub plan or an explicit owner decision
to make this repository public is required before enabling automatic merge.

### 5. Cloudflare Production deployment via Workers Builds (single mechanism)

- Use Cloudflare Workers Builds GitHub integration as the only Production
  deployment mechanism; GitHub Actions never deploys Production and holds no
  Production credentials.
- Build command: `PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build`
  (Workers Builds injects `WORKERS_CI_COMMIT_SHA`); this produces
  `.cloudflare/output/v1`.
- Deploy command: `npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"`.
- Provisioning is a separate, explicit command documented in
  `docs/ci/cloudflare-deployment.md`, implemented by
  `scripts/ci/configure-cloudflare-builds.mjs` (`--dry-run` first). It requires
  a Cloudflare API token and the GitHub repository connection; neither exists
  today, so activation is **Blocked** until the owner provides credentials and
  confirms the Worker/domain. The script refuses to overwrite an unrelated
  active Worker and never creates paid resources.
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
  Cloudflare credentials (absent → reports blocker). Database recovery is
  explicitly out of automatic scope and never deletes/overwrites data.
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
  `main`, exact head SHA, successful `quality-gate` and all required checks for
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
- A weekly maintenance review checklist is documented in
  `docs/ci/maintenance.md` (dependency updates, advisories, deprecated packages,
  temporary overrides, build/bundle size, Cloudflare compatibility). Frequency
  and Actions-minute cost are documented so the owner can tune them.

## Risks / Trade-offs

- **Free plan / private repo lacks branch protection, rulesets, required checks,
  and Auto-Merge** → Cannot prevent an admin agent from bypassing checks;
  mitigate with merge script verification, Critical-change refusal without
  independent QA, and a blocker report recommending a plan upgrade or public
  repo. Never claim the protection is active.
- **No Cloudflare credentials or Production Worker verified** → Deployment,
  verification, and rollback cannot be activated or verified; mitigate by
  shipping configuration, provisioning/verification/rollback scripts with
  dry-run and unit tests, and marking these items Blocked.
- **Adapter auto-enables `IMAGES` and `SESSION` KV bindings** → Possibly
  unnecessary Cloudflare services; mitigate by documenting as technical debt
  and leaving config unchanged until an official-option change is tested.
- **CI minutes on private Free plan (2,000/month)** → Nightly Full CI and E2E
  could consume minutes; mitigate with concurrency cancellation, artifact reuse,
  targeted E2E, and documented tuning.
- **Playwright browser download size/time** → Cache browsers in CI and install
  only Chromium; keep E2E targeted.
- **Node type-stripping limitations** (no enums/namespaces/parameter
  properties) → Keep unit tests to erasable TS/JS syntax; no build step for
  tests.
- **Temporary `overrides` and extraneous sharp WASM packages** → Do not run
  `npm audit fix --force`, do not delete lockfile entries or manually remove
  `node_modules` packages; revisit when upstream patches exist.
- **Workflow edits inside a PR** → Without required workflows/rulesets, a PR
  could edit the workflow that evaluates it; mitigate with Critical
  classification, policy manifest, independent QA, and merge refusal for
  Critical changes without evidence.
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
