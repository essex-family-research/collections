# Collections Admin API + Maps page (contract v1, platform `d070aa4`)

Implementation of platform tasks 3.1–3.11. **Nothing here is enabled in
production by merging alone**: switches stay OFF, the catalogue flag
(`WILLS_CATALOGUE_ENABLED`) is untouched, and every route fails closed until
the environment below is provisioned and Michael approves the production
migration + merge (merge to `main` deploys production).

## Environment (all absent ⇒ fail closed)

| Name | Purpose | Absent behaviour |
|---|---|---|
| `COLLECTIONS_ADMIN_DATABASE_URL` | Neon login in `collections_admin` role (migration `migrations/archive/001_admin_catalogue.sql`, **not applied to production**) | Admin/public metadata `503`; blurred preview `404` no bytes |
| `COLLECTIONS_ADMIN_ASSERTION_SECRET` | HMAC secret for platform-minted Admin assertions. **Value parity: this value must be exactly the same shared secret as the platform's `ADMIN_ASSERTION_HMAC_SECRET`** (same value, different env names per repo; rotate both together) | Assertion present ⇒ `503`; absent ⇒ `401` |
| `COLLECTIONS_AUTO_PUBLISH_ENABLED` | Muse auto-publish switch | Absent/anything but `true` ⇒ Muse publish `403` (OFF) |
| `STUDIO` service binding, or `STUDIO_AUTHORIZE_URL` + `STUDIO_SERVICE_CREDENTIAL` | Studio current-grant check `POST /api/admin/authorize` on **every** Admin request | `503`, no write |
| `ARCHIVES` R2 binding (exists) | Private originals + blurred derivatives | Upload/media `503` |
| `WILLS_IDENTITY_HMAC_SECRET` (exists) | Member ticket for Map originals | Guest/member file `401` |

## Assertion wire format (integration point)

Platform mints, after studio session/token resolution:

- `x-essex-admin-assertion`: **unpadded** base64url of the UTF-8 JSON
  `{assertionId, actorKind: USER|MUSE, actorId, grant: ADMIN|EDITOR,
  grantVersion, action, aud: "collections-admin-v1", iat, exp ≤ iat+60,
  nonce, service?: "studio"}`. `service: "studio"` is required (with
  `actorKind: USER`, never MUSE) for the internal-only actions
  `STATS_READ`, `ELIGIBILITY_EVALUATE` and `DECISION_APPLY`; catalogue
  read/write/publish/upload/export require a current ADMIN/EDITOR grant
  (Muse may not export).
- `x-essex-admin-signature`: **unpadded** base64url of
  `HMAC-SHA256(secret, "v1." + assertion)` where `assertion` is the exact
  `x-essex-admin-assertion` header value and `secret` is the shared value
  above (`COLLECTIONS_ADMIN_ASSERTION_SECRET` here ==
  `ADMIN_ASSERTION_HMAC_SECRET` on the platform). No hex, no `sha256=`
  prefix, no padding. **Platform lane must mint exactly this format at
  integration (task 6.2).** A JSON `null`/scalar assertion is `401`.

Collections verifies signature/audience/expiry/action/role matrix, claims
the nonce once via `collections.claim_nonce` (replay ⇒ `403`), then calls
studio authorize for the current grant (revoked ⇒ `403`, studio down ⇒
`503`). Admin writes also require same-origin (`Origin`/`Sec-Fetch-Site`
cross-site ⇒ `403`). The legacy `collections-wills` member ticket never
authorizes Admin work.

## Routes

Admin (Admin/Editor assertion): `GET|POST /api/admin/{wills|maps}`,
`GET|PATCH|DELETE /api/admin/{wills|maps}/{id}`,
`POST .../{id}/publish|unpublish`, `POST .../{id}/uploads`,
`PUT .../{id}/uploads/{uploadId}/content`, `POST .../complete`,
`POST .../{id}/eligibility`, `GET /api/admin/exports/{wills|maps}?format=csv|json`,
`GET /api/admin/stats`, `POST|GET /api/admin/operations/{operationId}`.

Public guest metadata (published only, `PRIVATE` records never included,
no file IDs):
`GET /api/public/{wills|maps}`, `GET /api/public/{wills|maps}/{id}`,
`GET /api/public/maps/{id}/blurred-preview` (binary WebP, `no-store`, only
with evidenced public-display rights; otherwise `404` no bytes).

Member originals: `GET /api/maps/{id}/image`, `GET /api/maps/{id}/download`
(guest `401`; `PRIVATE` `403`; `VIEW_ONLY` download `403`; file rights not
`allowed` `403`). Wills PDF route unchanged.

Envelopes `{data}` / `{items,nextCursor}`; errors
`{error:{code,message,details?},requestId}`; `ETag: "vN"` / `If-Match`
(missing `428`, stale `409` + `currentVersion`); UUID `Idempotency-Key` on
create/publish/unpublish/upload stage+complete — the key is atomically
reserved before the mutation runs (concurrent same-key ⇒ `409` in-progress,
replay audited `REPLAY`, changed payload `409`); uploads JPG/PNG/PDF/DOCX
with magic-byte sniffing, bounded streaming read, 25 MiB/file, 100 MiB/record
atomic quota, DB-claimed content (no `UPLOADED` overwrite), checksum-verified
atomic complete with expiry recheck, staged partials expire after 1 hour.
Publish and studio APPROVE re-run eligibility inside the transition
(HOLD publish ⇒ `409 eligibility_hold` with reasons; HOLD APPROVE ⇒
`NO_EFFECT`, audited `NO_EFFECT` never `SUCCESS`). Create with a duplicate
archive+reference ⇒ `409 duplicate_record`; create `fileIds` are validated
(files attach via uploads); PATCH `fileIds` reorders exactly the record's
files. Admin GET returns `assets[]` descriptors plus
`publicDisplayRights`/`publicDisplayEvidence` (never R2 keys). Exports accept
`?format=csv|json&status=ALL|PUBLISHED|DRAFT|NEEDS_REVIEW|UNPUBLISHED`.
Every mutation audits actor/action/before/after/reason/request ID in the
same statement as the mutation; audit failure rolls the mutation back.

Public Map DTO is a superset of the fixture: it adds `collection`, `rights`,
`preview: BLURRED|PLACEHOLDER`, `fileName`, `downloadRights` for the Maps
page. Admin PATCH additionally accepts `publicDisplayRights`
(`EVIDENCED|UNKNOWN|RESTRICTED`) + `publicDisplayEvidence` so evidenced
rights can be recorded; the catalogue DTO itself is unchanged.
Unpublish/delete return the fixture summary `{id,kind,status,version}`;
publish returns the full record.

## Deferred / unverified

- **Blurred derivative generation**: implemented via the Cloudflare Images
  binding (`IMAGES`, enabled by the Astro adapter per build log) — 320px,
  blur 250, WebP, `no-store`, rights rechecked per request — with fallback
  to a pre-generated derivative at private R2 key
  `maps/{id}/blurred-320.webp`. Runtime binding availability, blur strength
  and cost are **unverified** until a preview deploy with a real
  rights-evidenced Map; if the binding is absent and no derivative is
  stored, the route 404s and the card placeholder shows.
- Production migration, Neon writer login, assertion secret, studio binding
  and switch enablement are Michael's gates; dev/preview DB verification of
  the migration is still required before merge.
- Cloudflare request-body/streaming limits for 25 MiB uploads and mobile
  Safari are unverified. Upload content is read with a bounded streaming
  cap (declared length + staged length), but the verified bytes are still
  held in memory for R2 put — check Worker memory limits before enabling.
- Blurred preview additionally requires recorded evidence when
  `EVIDENCED`, a rights-`allowed` source image, and a non-`PRIVATE` record.
- Maps page member hint is a signature-only identity check at SSR (nonce is
  claimed only on API routes); platform ingress must forward the member
  ticket on `/maps` for members to open the viewer without sign-in.
