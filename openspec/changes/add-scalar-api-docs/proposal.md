# Proposal

## Why

The collections backend (public Wills/Maps metadata, member media, Admin
catalogue API) has no browsable API reference. Admins and integrators must
read `docs/admin-api.md` plus source to learn paths, auth headers and status
codes, and nothing fails CI when the documented surface drifts from the real
routes. Michael approved Scalar API docs for collections on 2026-12-30.

## What Changes

- Add an OpenAPI 3.1 document (`src/lib/api-docs/openapi.json`) describing
  only real implemented endpoints: health, public guest metadata, member
  Wills search/facets/PDF, member Map image/download, the Admin catalogue
  API (including studio-service-only stats/eligibility/operations), and the
  docs routes themselves. No secrets, storage keys, presigned URLs or
  credential examples.
- Serve a Scalar reference page at `GET /api/docs` and the document at
  `GET /api/docs/openapi.json`, both Admin-grant-only through the existing
  assertion verification + studio authorize flow, fail-closed
  (guest/member/Editor 401/403 with no spec or bundle reference in the body,
  infrastructure unavailable 503), `Cache-Control: no-store`, noindex. The
  spec is imported from `src/`, never a static public asset.
- Bundle the pinned `@scalar/api-reference` package (exact version in
  `package.json`, MIT licence verified from the installed package);
  self-hosted only — no CDN script, no Scalar proxy, `persistAuth` off,
  telemetry off, same-origin try-it with runtime-supplied assertion headers.
- Add unit tests: synthetic-assertion access tests for page and spec, and an
  anti-drift test enumerating real `src/pages/api/**` routes against the
  OpenAPI paths/methods (omissions require an allowlist entry with a reason;
  currently none — every route is documented).

## Capabilities

### New Capabilities

- `api-docs`: Admin-only Scalar reference + OpenAPI document with
  anti-drift enforcement.

### Modified Capabilities

None. No existing route, auth rule, switch or contract changes.

## Impact

- Expected risk: classified deterministically from the diff
  (`scripts/ci/classify-risk.mjs`); auth-adjacent new routes, so independent
  security QA is required before merge. Merging `main` deploys production,
  so merge stays Michael's gate; switches stay OFF and nothing here enables
  them, applies migrations, or creates grants.
- Security boundary: the docs surface is at least as restricted as the Admin
  catalogue read it documents (ADMIN only, stricter than Admin/Editor).
  The generic Scalar JS/CSS bundle is a hashed static asset like every other
  `_astro` asset; its URL and the spec are only ever sent to an authorized
  Admin, and the bundle contains no spec, secret or credential.
- Out of scope: platform minting/signing changes, a dedicated `DOCS_READ`
  assertion action (needs platform + studio support first), enabling any
  production switch, and documenting non-API HTML pages (`/`, `/wills`,
  `/maps`).
