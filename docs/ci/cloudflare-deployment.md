# Cloudflare deployment

The intended single Production mechanism is Cloudflare Workers Builds connected
to this repository. GitHub Actions tests and merges; Cloudflare builds/deploys
`main`; the verification workflow checks the resulting URL.

## Verified live state (updated 2026-12-29)

- **Production deployment is active.** Cloudflare Workers Builds is connected
  to `essex-family-research/collections` (production branch `main`, root `/`,
  build/deploy commands as listed below, `SESSION` KV + `IMAGES` + `ASSETS`
  bindings, collections build token present). The **first Production deploy
  succeeded**: Worker `collections` at
  <https://collections.wudessex.workers.dev>, version
  `dd27b417-d0b1-44d0-b22b-33dce9c1934e`. Coordinator-verified:
  `GET /api/health` → HTTP 200 `{"status":"ok","service":"collections","version":"0.0.1",...}`
  and the homepage → HTTP 200. (The first deploy's `commit` field reported
  the invalid value `"main"` — see the known issue below.) **Every merge since
  has deployed and been verified with its own SHA:** `2db939c` (PR #5),
  `6507bb1` (PR #4), and `78f0fc6afa42c1a9fc9e053ba4310b4cc3bbdf2b` (PR #6) —
  each confirmed as health `commit=<merge SHA>` + homepage 200; the current
  latest (`78f0fc6…`) re-observed first-hand 2026-12-29 via both a plain
  `GET /api/health` and a local `verify-production.mjs` run (`ok: true`).
- **Preview/non-production branch builds are OFF — Michael-confirmed, not
  team-verified.** Michael confirmed on 2026-12-29 01:18 MST that the
  "Builds for Preview branches" toggle is OFF. The team cannot independently
  read this dashboard state: the Builds API still returns HTTP 403 for the
  team token (needs `workers-ci.read` / `workers-scripts.metadata_read`).
  Earlier PR #5 head `3aef2ad` did show a successful
  "Workers Builds: collections" check (observed before/around the toggle
  change); that observation is recorded but not treated as contradicting the
  toggle, and preview-off is **not** claimed as team-verified. It is further
  corroborated by the absence of any Workers Builds check on PR head commits
  across PRs — still not a dashboard read.
- **`PRODUCTION_URL` is pending Michael (owner step).** The repository
  GitHub App cannot set repository variables (HTTP 403
  `Resource not accessible by integration` — GET re-verified first-hand
  2026-12-29 on both the single-variable and list endpoints; an earlier POST
  attempt also returned 403, coordinator-verified), so `PRODUCTION_URL`
  (expected value `https://collections.wudessex.workers.dev`) must be set by
  Michael. The `production-verify` workflow (workflow id `472631536`) is
  active: auto-merge dispatched it right after the PR #6 merge (run
  52488730955, head `78f0fc6`, 2026-12-29T09:12:45Z) and it also runs on
  pushes; each run fails closed for the variable alone (52488730955 failed at
  the "Verify production identity and health" step). The script itself is
  proven against production: a local run with expected SHA `78f0fc6…`
  returns `ok: true` (health 200, homepage 200 — re-run first-hand 2026-12-29).
- The Builds API remains **HTTP 403** with the team token, so build
  settings, build history, and effective build variables are readable only
  by the owner in the dashboard; Worker runtime error logs are likewise not
  readable from this environment — both stay **unverified**.

## One-time owner setup (dashboard steps; completed items marked)

- [x] Connect the repository in the Cloudflare dashboard (Workers & Pages →
  Builds → connect `essex-family-research/collections`) and verify Worker
  identity `collections`, production branch `main`, root `/`, bindings, and
  billing impact — done; first production deploy verified above.
- [ ] Set the GitHub repository variable `PRODUCTION_URL` (owner-only; the
  App gets HTTP 403 `Resource not accessible by integration` on repository
  variables — GET re-verified first-hand 2026-12-29, POST also 403) —
  pending Michael.
- [ ] Owner reads Worker → Settings → Build to confirm the effective build
  command and build variables (needed to close the `commit=main` diagnosis
  below; team access needs a token with `workers-ci.read`).

`scripts/ci/configure-cloudflare-builds.mjs` defaults to a dry-run and
refuses apply without explicit configuration; it reports the activation
blocker rather than overwriting any Worker.

## Build and deploy commands

Workers Builds commands are:

```text
PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build
npx cf deploy --prebuilt --tag "$WORKERS_CI_COMMIT_SHA"
```

- Build targets Worker `collections`, repository
  `essex-family-research/collections`, production branch `main`.
- The build injects only a public commit identifier into `/api/health`; no
  secret is embedded.
- **Preview builds must never deploy to Production**: preview builds are
  isolated from Production routes, custom domains, and write credentials.
- The `cf` 1.4.0 CLI confirms `deploy --prebuilt --tag` flags; `cf deploy`
  without `--dry-run` replaces active traffic, and `--force` must not be used.

### Temporary `cf@1.4.0` compatibility patch for workers-sdk #16167

The project pins `cf` to exactly `1.4.0` while the upstream strict Dashboard
configuration comparator mishandles the Workers API's default
`services[].environment: "production"` metadata. On clean installs,
`scripts/ci/patch-cf-16167.mjs` applies a source-hash-checked patch to the
published comparator bundle. It treats that one remote default as equivalent
to an omitted local environment **only when the unique service binding has an
identical binding name and every remaining field matches**. The original
published comparator still checks the rest of the Worker configuration.

The patch does not change the generated binding or upload serialization: the
local `STUDIO` binding remains targeted at `editorial-studio-preview`, with no
Worker rename or `--force`. The Workers API documents `production` as the
default service-binding environment. Target, entrypoint, non-default
environment, binding removal, vars, and other configuration differences
remain subject to the published strict comparison. Duplicate or malformed
service bindings are not normalized. If the pinned package's bundle hash or
comparator anchor differs, installation fails closed.

Regression tests import and execute the actual `cf@1.4.0` published comparator
after patching (`tests/unit/cf-16167.test.mjs`). On authorized temporary
Workers, the caller was deployed from the Dashboard with
`CF_BINDING_TEST=dashboard-test`; its version metadata reported `source:
"dash"` and `STUDIO -> studio-cf-binding-test` with
`environment: "production"`. The unpatched CLI then reproduced the exact
production failure and aborted before upload, leaving the version list
unchanged. With the pinned patch, two subsequent CLI uploads both succeeded
without `--force`; both retained the exact target, production environment, and
test variable. The caller returned HTTP 200 with the target's test response.
The temporary Workers were deleted and an account inventory confirmed their
absence while `collections` and `editorial-studio-preview` remained present.

When Cloudflare ships an official fix, update the exact `cf` pin and lockfile.
The postinstall patch is version-scoped and becomes a no-op for any version
other than `1.4.0`; then remove the patch script, its regression test, and this
section after confirming the upstream comparator covers the same cases.

Required values are `CF_ACCOUNT_ID`, `CF_WORKER_NAME`, `GITHUB_REPOSITORY`,
`CLOUDFLARE_API_TOKEN`, and the GitHub repository variable `PRODUCTION_URL`.
Production credentials must never be available to pull-request code. The
`production-verify` workflow fails closed with an explicit blocker message
while `PRODUCTION_URL` is unset (pending Michael — see above).

## Known issue: `/api/health` reported `commit: "main"` on the first deploy (diagnosed; fail-closed fix landed in PR #6 and is verified in production)

**Observed:** the **first** Production deploy returned `"commit":"main"`
instead of the deployed commit SHA (coordinator-verified 2026-12-29). The
**latest `main` deploy returns the full SHA** — re-observed first-hand
2026-12-29 at `https://collections.wudessex.workers.dev/api/health`
(`commit` = `2db939cf6dc05297740076860357b1ca6a106f6a`, homepage 200) — so
`PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA` resolves to a full SHA in the
current build container. The earlier `"main"` value came from the build
environment at the time of the first deploy; which exact cause is still
unverified (Builds API 403 — see below).

**Root cause (in-repo evidence):**

- `src/pages/api/health.ts:10` — `const COMMIT: string =
  import.meta.env.PUBLIC_COMMIT_SHA ?? "unknown";` — is a **build-time**
  constant: Vite/rolldown statically inlines it during `astro build`. There
  is no runtime read of `process.env` or of Worker `env` bindings anywhere
  in this path, `astro.config.mjs` declares no `define`/env configuration,
  and `cloudflare.config.ts` declares only the `ASSETS` binding — so the
  reported value is exactly whatever `PUBLIC_COMMIT_SHA` held in the build
  container.
- Local reproduction with the repo's own toolchain (`astro build`):
  `PUBLIC_COMMIT_SHA=<40-hex sha>` → built chunk contains
  `var COMMIT = "<sha>"`; unset → `var COMMIT = "unknown"`; empty string →
  `var COMMIT = ""`. **No code path in this repository can emit `"main"`** —
  the only `"main"` literals are the production-branch defaults in
  `scripts/ci/configure-cloudflare-builds.mjs:18`; neither value feeds the build
  environment.
- Therefore the production build container resolved
  `PUBLIC_COMMIT_SHA=$WORKERS_CI_COMMIT_SHA npm run build` with
  `$WORKERS_CI_COMMIT_SHA` expanding to `main`, **or** the dashboard's
  effective build command/build variables differ from the documented command
  (e.g. a branch variable — `WORKERS_CI_BRANCH` is `main` for pushes to the
  production branch — or an override of the injected default; Cloudflare
  documents that default build variables are overridable under Settings →
  Build variables). Cloudflare's documented value for
  `WORKERS_CI_COMMIT_SHA` is the full SHA-1 of the commit.
- **Unverified:** which of those happened. The Builds API 403 blocks the
  team from reading the effective build command/variables; closing this
  requires the owner to read Worker → Settings → Build (or grant a token
  with `workers-ci.read`). The latest deploy returning the full main SHA
  shows the build variable resolves correctly now, but does not reveal which
  of the two causes produced `main` on the first deploy.
- The repository's own contract already forbids this value:
  `tests/e2e/health.spec.ts:14` and `tests/integration/server.test.mjs:84`
  require `/^([0-9a-f]{7,40}|unknown)$/`.

**`production-verify` verdict: fail-closed either way.**
`.github/workflows/production-verify.yml:42` passes `EXPECTED_COMMIT_SHA`
(dispatch `commit` input, else `github.sha`) and
`scripts/ci/verify-production.mjs:52` reports a commit mismatch and exits 1.
Before this fix, an invalid build value produced
`commit mismatch: expected <40-hex sha>, got main`; with the fail-closed
resolver (landed in PR #6) an invalid value reports `unknown`, so verification
still fails — but never by matching a branch name — while the current
production value (full main SHA, `78f0fc6afa42c1a9fc9e053ba4310b4cc3bbdf2b`)
matches an expected SHA. The same
`validateHealth` helper backs the post-`--execute` rollback health poll, so
rollback verification behaves identically. The recommended order has been
followed: the health fix landed first (PR #6, deploy verified) — setting
`PRODUCTION_URL` is now the only remaining step.

**Fix status (delivered by PR #6, the QA-required follow-up; re-verified 2026-12-29):**

1. **Done — landed in PR #6 (`78f0fc6`), deployed and verified:** pure
   `resolveCommit` helper (`src/lib/commit.mjs`)
   — only a hex SHA (7–40 chars, normalized lowercase) is reported;
   `"main"`, `""`, `undefined`/`null`, non-hex text, and 41+-char hex all
   report `unknown` — and `src/pages/api/health.ts` routes
   `PUBLIC_COMMIT_SHA` through it. Unit tests:
   `tests/unit/health-commit.test.mjs` (331/331 with the PR head
   `2a0854d`, DeepSeek QA PASS). Production now reports
   `commit=78f0fc6afa42c1a9fc9e053ba4310b4cc3bbdf2b`, homepage 200.
2. **Not implemented — still planned:** the `scripts/ci/assert-commit-sha.mjs`
   build-command guard (fails the CI build on a missing/non-SHA
   `$WORKERS_CI_COMMIT_SHA`, keeping the `unknown` fallback for local
   builds), plus owner confirmation of — and correction of any drift in —
   the dashboard build command/variables (Builds API 403 blocks team reads).
3. **Unit tests done (with PR #6).** The build-artifact assertion was executed
   as a local PR gate, not added as a permanent test: building with
   `PUBLIC_COMMIT_SHA=main` inlines `resolveCommit("main")` (the built chunk
   no longer contains `var COMMIT = "main"`) and the built preview server
   reports `commit:"unknown"`; building with a full SHA round-trips that
   SHA. The existing contracts (`tests/e2e/health.spec.ts:14`,
   `tests/integration/server.test.mjs:84` — `/^([0-9a-f]{7,40}|unknown)$/`)
   keep guarding every build.
4. **Deploy verification done; `production-verify` still variable-blocked.**
   PR #6 merged (auto-merge run 52488678407) and Workers Builds deployed
   `main` — health `commit=78f0fc6…` + homepage 200 verified first-hand
   2026-12-29, and `node scripts/ci/verify-production.mjs --url
   https://collections.wudessex.workers.dev --commit 78f0fc6…` passes
   locally. The workflow run itself (52488730955) still fails closed solely
   on the unset `PRODUCTION_URL` — pending Michael, as above.
