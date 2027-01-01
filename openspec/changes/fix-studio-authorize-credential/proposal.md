# Proposal

## Why

Verified bug in the studio authorize transport used by every Admin request
(`studioAuthorizer` in `src/lib/admin/auth.ts`):

- The `env.STUDIO` service-binding path sent **no credential header at all**,
  but studio (`editorial-studio-preview`) requires header `x-internal-secret`
  equal to its `INTERNAL_BINDING_SECRET` on **every** `/api/*` call (missing
  or short secret ⇒ 503; mismatch on `/api/admin/authorize` ⇒ 401). A service
  binding carries no caller identity, so the header is required on both
  paths — without it, every Admin authorize call fails closed 503 (or 503
  at studio) in production once the binding exists.
- The URL path sent the credential under the wrong header name
  (`x-essex-service-credential`), which studio never checks → 401/503.
- `cloudflare.config.ts` declared no `STUDIO` binding at all, so the binding
  path was dead configuration while the platform binds the studio service.

## What Changes

- `src/lib/admin/auth.ts` `studioAuthorizer`: require
  `STUDIO_SERVICE_CREDENTIAL` to be a string of length ≥ 16 on **both**
  paths (binding and URL) **before any fetch**; missing/short throws (the
  existing caller maps it to 503, no write). Both paths send header
  `x-internal-secret` with the credential; `x-essex-service-credential` is
  removed entirely. File header comment documents the header name and value
  parity (`STUDIO_SERVICE_CREDENTIAL` here == `INTERNAL_BINDING_SECRET` on
  studio — same shared value, different env names; rotate together).
- `cloudflare.config.ts`: declare
  `STUDIO: bindings.worker({ worker: "editorial-studio-preview" })` (same
  target platform binds) with a comment that authorize still requires the
  secret header and that the binding target and secret are retargeted/
  rotated together at studio production cutover. No other binding or flag
  changes (`SESSION`, `ARCHIVES`, `ASSETS`, `WILLS_CATALOGUE_ENABLED`
  untouched).
- New unit tests (`tests/unit/admin-studio-authorizer.test.mjs`): header
  parity and absence of the old header on both paths, fail-closed
  no-fetch on missing/short credential for both env shapes, and
  403 → `{allowed:false,...}` vs 401/503 → throw.
- `docs/admin-api.md` STUDIO row updated to the new binding/header/parity
  truth.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `admin-connection`: studio current-grant check transport now mandates the
  shared service credential as header `x-internal-secret` on every path,
  fail-closed before any network call when it is absent or too short.

## Impact

- Expected risk: `cloudflare.config.ts` is delivery/deploy config, so the
  deterministic classifier floors this at **Critical** (confirmed by
  `scripts/ci/classify-risk.mjs` after commit); auth code (`src/lib/`) is
  High. Critical delivery-policy changes are never auto-merged — owner
  owner authorization and exact-head automated checks required; no separate AI review gate.
- Security boundary: strictly fail-closed and stricter than before — no
  request is sent without a ≥16-char credential, and studio receives the
  exact header it validates on both paths. No secret values are committed,
  logged, or tested with literals (tests build synthetic strings).
- Out of scope: studio repo changes, rotating or placing any secret value,
  platform minting changes, retargeting the binding at studio production
  cutover, enabling any switch, and any other binding/flag.
