# Collections API docs (Scalar, Admin-only)

Michael approved 2026-12-30. **Merging alone enables nothing**: switches
stay OFF, and both docs routes fail closed until the Admin assertion secret,
nonce database and studio authorize are provisioned (same environment as
`docs/admin-api.md`).

## Routes

- `GET /api/docs` — Scalar reference page. Admin-grant-only: existing
  assertion verification + studio authorize current-grant check, then
  ADMIN + human + non-service enforced locally. Guest/member/Editor/Muse/
  service assertions get 401/403 with no spec or bundle reference in the
  body; unavailable infrastructure is 503. `Cache-Control: no-store`,
  noindex, same-origin CSP.
- `GET /api/docs/openapi.json` — OpenAPI 3.1 document behind the identical
  gate. Imported from `src/lib/api-docs/openapi.json`, never a static
  public asset.

The page embeds the OpenAPI document for the authorized Admin (a browser
fetch could not carry assertion headers). Try-it is same-origin; assertions
are single-use and live at most 60 seconds, so each try-it request needs a
freshly minted assertion+signature pasted into the Scalar auth UI
(`persistAuth` off, nothing embedded or stored). A platform docs-minting
flow and a dedicated `DOCS_READ` action are follow-ups (see
`openspec/changes/add-scalar-api-docs/design.md`); until then the gate
reuses the `CATALOGUE_READ` action with a stricter ADMIN-only check.

## Coverage

35 paths / 43 operations: health, public guest metadata, member Wills
search/facets/PDF, member Map image/download, Admin catalogue CRUD,
uploads, exports, studio-service-only stats/eligibility/operations, and
the docs routes themselves. Omissions: none. The anti-drift unit test
(`tests/unit/api-docs.test.mjs`) enumerates `src/pages/api/**` and fails
CI on any undocumented route or documented-but-missing operation.

## Package

- `@scalar/api-reference` **1.89.0** (pinned exact in `package.json`),
  licence **MIT** (verified from the installed package's `package.json`).
- Self-hosted from the installed package via Vite; no CDN script, no
  `proxyUrl` (blanked, including `externalUrls`), telemetry off.
- Bundle impact (measured 2026-12-30 build): ~4.65 MB raw hashed `_astro`
  JS assets (133 asset files total including pre-existing PDF/Wills
  assets), loaded only by the Admin docs page, plus the Scalar CSS
  (402,711 bytes) inlined only into the authorized Admin page. The Worker
  bundle and all other pages are unaffected. The generic bundle contains
  no spec, secret or credential; its URLs are only sent to an authorized
  Admin.
