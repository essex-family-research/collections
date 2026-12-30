# Wills identity contract (platform companion)

Status: pilot, **flag ON** (`WILLS_CATALOGUE_ENABLED=true`, enabled by
Michael 2026-12-30 — dashboard + code agree; rollback = set `"false"` and
redeploy). Approved by Michael, 2026-12-29. This document is the collections-side
companion contract for platform identity signing. It does **not** modify any
platform code; the platform repository implements the signing side against
this contract and links back here with its own change URL/commit.

## Scope and routing

- Same-host routing: the platform routes `/wills` and `/api/wills/*` to
  collections on the shared hostname. Collections serves
  `GET/HEAD /api/wills/{id}/pdf?download=0|1` itself (collections-owned in
  this pilot; R2 access goes through the Worker `ARCHIVES` binding, never a
  presigned or browser-direct URL).
- Direct host access — a request that reaches collections **without** a valid
  signed identity header — is a `401`, always. Collections fails closed:
  missing secret, missing header, malformed token, bad signature, expired or
  oversized claims, unknown role, or a replayed nonce are all the same
  `401`/`null`.

## Identity header contract

Two headers, added by the platform at the edge before the request reaches
collections:

| Header | Value |
| --- | --- |
| `x-essex-identity` | base64url-encoded JSON: `{sub, role, aud, iat, exp, nonce}` |
| `x-essex-signature` | base64url-encoded HMAC-SHA256 over the ASCII string `"v1." + <x-essex-identity header value, byte-for-byte>` |

Claim rules (verified by `src/lib/wills/server/identity.ts`):

- `sub`: subject identifier, 1–128 characters, no control characters.
- `role`: exactly `member` or `owner`.
- `aud`: exactly `collections-wills`.
- `iat`, `exp`: integer Unix seconds. `exp - iat` must be `<= 60` seconds and
  `exp > iat`; the token is rejected once `exp` is reached; `iat` may be at
  most 5 seconds in the future (clock skew allowance).
- `nonce`: 16–128 characters, no control characters. Fresh per signature.
  Collections claims each nonce exactly once in Neon via
  `collections.claim_nonce` (migration 003, SECURITY DEFINER; only the
  SHA-256 hash is stored, purged after the token lifetime plus 60s), so a
  replay against a different isolate within the 60-second window is still
  rejected. There is no per-isolate fallback: if the claim cannot run
  (split DB URL missing, Neon unreachable) the request fails closed `503`.

Verification uses WebCrypto HMAC-SHA256 with `COLLECTIONS_IDENTITY_HMAC_SECRET`
and a constant-time signature comparison. The name is the **same on both
sides**: the platform signer reads the identical
`COLLECTIONS_IDENTITY_HMAC_SECRET` (platform signer == collections verifier),
and the secret serves both Wills and Maps. Its value was placed by Michael
on both sides (2026-12-30), and both switches are ON (platform
`WILLS_PROXY="on"`, collections `WILLS_CATALOGUE_ENABLED` text `"true"`).
Until the database URL secrets are placed and the target Neon branch is
migrated, guests are blocked `401` before any DB lookup and member requests
fail closed `503`. Every range request
re-verifies the identity — nothing is cached across requests or users.

## Enforcement points

- `GET /api/wills/search` and `GET /api/wills/facets`: flag off ⇒ `503`
  (uncached) first; flag on ⇒ verified member signature required before
  input parsing, rate-limit accounting, and **any** database lookup (`401`
  otherwise, and a guest never touches the database). After the rate limit,
  the nonce is claimed in Neon (replay ⇒ `401`, claim store down ⇒ `503`),
  then search/facets read the reader member views
  (`collections.wills_member_catalogue` / `wills_member_revisions`:
  published rows only, no `source_*` columns) through the split
  `WILLS_READER_DATABASE_URL`. Success bodies are
  `Cache-Control: private, no-store`; the per-IP isolate limiter still
  applies before DB work.
- `GET/HEAD /api/wills/{id}/pdf`: flag off ⇒ `503`; unverified identity
  signature ⇒ `401` **before any lookup**; rate limit ⇒ `429`; non-UUID id
  ⇒ `400`; missing `WILLS_MEDIA_DATABASE_URL` or `ARCHIVES` binding ⇒
  `503`; nonce claim (replay ⇒ `401`, claim store down ⇒ `503`); lookup
  through the media view `collections.wills_media_documents` (the view
  performs the published JOIN, so the media role holds no catalogue or
  documents-table grant); unknown,
  unpublished, or **held** document (e.g. DOCX originals) ⇒ `404`; then
  `200`/`206` (single `bytes=` range incl. open-ended and suffix; multi-range
  and malformed ranges ⇒ `416` with `Content-Range: bytes */size`),
  `If-None-Match` hit ⇒ `304`, `HEAD` ⇒ headers only. Responses carry
  `Content-Type` from the stored mime, `Content-Disposition`
  inline/attachment by `?download=1`, `Accept-Ranges: bytes`,
  `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`.
- Audit: every PDF access emits one `console.info` JSON line
  `{event:"wills_document_access", sub, willId, status, range}` — the R2 key
  is never logged or returned.

## Secrets and bindings (collections side)

| Name | Kind | Notes |
| --- | --- | --- |
| `COLLECTIONS_IDENTITY_HMAC_SECRET` | Worker secret | Same name as the platform signer env (platform signer == collections verifier); serves Wills + Maps. Value placed by Michael on both sides 2026-12-30; never committed, never logged. Unset/absent ⇒ verification fails closed. |
| `WILLS_READER_DATABASE_URL` | Worker secret | Neon login in `collections_reader`: SELECT on the member views + EXECUTE `claim_nonce` only. Unset ⇒ claim fails closed `503`. |
| `WILLS_MEDIA_DATABASE_URL` | Worker secret | Neon login in `collections_media`: SELECT on the media view, INSERT audit, EXECUTE `claim_nonce` only. Unset ⇒ `503`. |
| `WILLS_CATALOGUE_ENABLED` | var (text) | Set to `"true"` in `cloudflare.config.ts` (Michael, 2026-12-30); only the exact string `"true"` enables the endpoints. Rollback = set `"false"` and redeploy. |
| `ARCHIVES` | R2 binding | Bucket `essex-archives`; originals under `wills/` are private; collections reads via the binding only. |
| `WILLS_DEV_DATABASE_URL` / `WILLS_DEV_BRANCH_ID` | env (scripts only) | Dev write scripts additionally require `--confirm-dev-branch=<branch-id>` and a dev sentinel row (`collections.wills_environment`, seeded by the owner on the dev branch only) binding endpoint host, branch id, and login role; see `scripts/wills/dev-guard.mjs`. |

## Production gates (owner: Michael)

The flag is **ON** (enabled by Michael 2026-12-30, dashboard + code agree;
rollback = set `WILLS_CATALOGUE_ENABLED="false"` and redeploy). Still
pending owner gates: the database URL secrets
(`WILLS_READER_DATABASE_URL`, `WILLS_MEDIA_DATABASE_URL`,
`COLLECTIONS_ADMIN_DATABASE_URL`) are not placed and the production Neon
migration is not applied — until then guests are blocked `401` before any
DB lookup and member requests fail closed `503`. Before the production
database migration and release, the owner must approve, with recorded
evidence:

1. Migrations `002`, `003` (views + `claim_nonce` + sentinel table), then —
   after this code is deployed — `004` (revoke legacy table grants) applied
   on the target branch in that order, and the grant matrix verified:
   reader = member views + claim only (no draft rows, no `source_*`, no
   documents), media = media view + audit insert + claim only, no DELETE
   grants anywhere. Split reader/media Worker secrets set from logins in
   those roles; the legacy single `WILLS_DATABASE_URL` is retired.
2. Platform signing implemented against this contract and verified with a
   real member session plus a direct-host anonymous `401` probe.
3. Private R2 proof: `essex-archives/wills/` denies anonymous reads; legacy
   public media remediated.
4. Distributed rate limiting (the per-isolate limiter is a secondary guard
   only), CSP, and same-host routing verified on the target account.

No production credential, role, or permission change is made by this
repository without explicit owner approval.
