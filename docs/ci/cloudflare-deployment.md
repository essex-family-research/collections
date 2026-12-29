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
  and the homepage → HTTP 200. (The `commit` field is currently wrong — see
  the known issue below.)
- **Preview/non-production branch builds are OFF — Michael-confirmed, not
  team-verified.** Michael confirmed on 2026-12-29 01:18 MST that the
  "Builds for Preview branches" toggle is OFF. The team cannot independently
  read this dashboard state: the Builds API still returns HTTP 403 for the
  team token (needs `workers-ci.read` / `workers-scripts.metadata_read`).
  Earlier PR #5 head `3aef2ad` did show a successful
  "Workers Builds: collections" check (observed before/around the toggle
  change); that observation is recorded but not treated as contradicting the
  toggle, and preview-off is **not** claimed as team-verified.
- **`PRODUCTION_URL` is pending Michael (owner step).** The repository
  GitHub App cannot set repository variables (HTTP 403, `actions:read`), so
  `PRODUCTION_URL` (expected value
  `https://collections.wudessex.workers.dev`) must be set by Michael. The
  `production-verify` workflow (workflow id `472631536`) is active and fails
  closed with an explicit blocker while the variable is unset.
- The Builds API remains **HTTP 403** with the team token, so build
  settings, build history, and effective build variables are readable only
  by the owner in the dashboard.

## One-time owner setup (dashboard steps; completed items marked)

- [x] Connect the repository in the Cloudflare dashboard (Workers & Pages →
  Builds → connect `essex-family-research/collections`) and verify Worker
  identity `collections`, production branch `main`, root `/`, bindings, and
  billing impact — done; first production deploy verified above.
- [ ] Set the GitHub repository variable `PRODUCTION_URL` (owner-only; the
  App gets HTTP 403 `actions:read`) — pending Michael.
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

Required values are `CF_ACCOUNT_ID`, `CF_WORKER_NAME`, `GITHUB_REPOSITORY`,
`CLOUDFLARE_API_TOKEN`, and the GitHub repository variable `PRODUCTION_URL`.
Production credentials must never be available to pull-request code. The
`production-verify` workflow fails closed with an explicit blocker message
while `PRODUCTION_URL` is unset (pending Michael — see above).

## Known issue: `/api/health` reports `commit: "main"` (diagnosed; fix planned, not implemented here)

**Observed:** production `/api/health` returns `"commit":"main"` instead of
the deployed commit SHA (coordinator-verified 2026-12-29; independently
re-observed at `https://collections.wudessex.workers.dev/api/health`).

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
  `scripts/ci/configure-cloudflare-builds.mjs:18` and the auto-merge dispatch
  ref in `scripts/ci/auto-merge.mjs:667`, neither of which feeds the build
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
  with `workers-ci.read`).
- The repository's own contract already forbids this value:
  `tests/e2e/health.spec.ts:14` and `tests/integration/server.test.mjs:84`
  require `/^([0-9a-f]{7,40}|unknown)$/`.

**`production-verify` verdict: it would fail (fail-closed) on the commit
mismatch.** `.github/workflows/production-verify.yml:42` passes
`EXPECTED_COMMIT_SHA` (dispatch `commit` input, else `github.sha`) and
`scripts/ci/verify-production.mjs:52` reports
`commit mismatch: expected <40-hex sha>, got main` and exits 1 — so the
first `production-verify` run after `PRODUCTION_URL` is set would be red
until the health commit source is fixed. The same `validateHealth` helper
backs the post-`--execute` rollback health poll, so rollback verification
would fail identically. Recommended order: land the health fix first, then
set `PRODUCTION_URL`.

**Planned fix (for a later QA-required auto-merge proof PR — deliberately
NOT implemented in this Critical PR):**

1. `src/pages/api/health.ts`: resolve the build-time value through a pure
   helper that accepts only a hex SHA (7–40 chars) and reports `unknown` for
   anything else (e.g. `main`), so verification fails closed rather than
   comparing against a branch name.
2. Build-command hardening: a `scripts/ci/assert-commit-sha.mjs` guard in
   the Workers Builds build command that fails the build when
   `$WORKERS_CI_COMMIT_SHA` is missing or not a SHA **when running in CI**
   (local builds keep the `unknown` fallback), plus owner confirmation of —
   and correction of any drift in — the dashboard build command/variables.
3. Tests: unit tests for the pure commit-resolution helper (SHA accepted;
   `main`/empty/undefined → `unknown`) and, if cheap, a build-artifact
   assertion on the inlined `var COMMIT` literal.
4. Verify after deploy: `production-verify` (or
   `npm run ci:verify-production -- --url <PRODUCTION_URL> --commit <main sha>`)
   reports the pushed main SHA in `commit` with HTTP 200 and homepage 200.
