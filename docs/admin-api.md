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
| `COLLECTIONS_ADMIN_ASSERTION_SECRET` | HMAC secret for platform-minted Admin assertions | Assertion present ⇒ `503`; absent ⇒ `401` |
| `STUDIO` service binding, or `STUDIO_AUTHORIZE_URL` + `STUDIO_SERVICE_CREDENTIAL` | Studio current-grant check `POST /api/admin/authorize` on **every** Admin request | `503`, no write |
| `ARCHIVES` R2 binding (exists) | Private originals + blurred derivatives | Upload/media `503` |
| `WILLS_IDENTITY_HMAC_SECRET` (exists) | Member ticket for Map originals | Guest/member file `401` |

## Assertion wire format (integration point)

Platform mints, after studio session/token resolution:

- `x-essex-admin-assertion`: base64url JSON `{assertionId, actorKind: USER|MUSE,
  actorId, grant: ADMIN|EDITOR, grantVersion, action, aud:
  "collections-admin-v1", iat, exp ≤ iat+60, nonce}`
- `x-essex-admin-signature`: base64url `HMAC-SHA256(secret, "v1." + assertion)`

Collections verifies signature/audience/expiry/action, claims the nonce once
via `collections.claim_nonce` (replay ⇒ `403`), then calls studio authorize
for the current grant (revoked ⇒ `403`, studio down ⇒ `503`). The legacy
`collections-wills` member ticket never authorizes Admin work. **Platform
lane must confirm/mint exactly this format at integration (task 6.2).**

## Routes

Admin (Admin/Editor assertion): `GET|POST /api/admin/{wills|maps}`,
`GET|PATCH|DELETE /api/admin/{wills|maps}/{id}`,
`POST .../{id}/publish|unpublish`, `POST .../{id}/uploads`,
`PUT .../{id}/uploads/{uploadId}/content`, `POST .../complete`,
`POST .../{id}/eligibility`, `GET /api/admin/exports/{wills|maps}?format=csv|json`,
`GET /api/admin/stats`, `POST|GET /api/admin/operations/{operationId}`.

Public guest metadata (published only, no file IDs):
`GET /api/public/{wills|maps}`, `GET /api/public/{wills|maps}/{id}`,
`GET /api/public/maps/{id}/blurred-preview` (binary WebP, `no-store`, only
with evidenced public-display rights; otherwise `404` no bytes).

Member originals: `GET /api/maps/{id}/image`, `GET /api/maps/{id}/download`
(guest `401`; `PRIVATE` `403`; `VIEW_ONLY` download `403`; file rights not
`allowed` `403`). Wills PDF route unchanged.

Envelopes `{data}` / `{items,nextCursor}`; errors
`{error:{code,message,details?},requestId}`; `ETag: "vN"` / `If-Match`
(missing `428`, stale `409` + `currentVersion`); UUID `Idempotency-Key` on
create/publish/unpublish/upload stage+complete, replay before If-Match,
changed payload `409`; uploads JPG/PNG/PDF/DOCX, 25 MiB/file, 100 MiB/record,
checksum-verified complete, staged partials expire after 1 hour.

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
  Safari are unverified. Upload content is buffered (`arrayBuffer`) — check
  Worker memory limits before enabling.
- Maps page member hint is a signature-only identity check at SSR (nonce is
  claimed only on API routes); platform ingress must forward the member
  ticket on `/maps` for members to open the viewer without sign-in.
