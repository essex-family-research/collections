# Proposal

## Why

Routing `www.essexfamilyresearch.org/maps/*` to this Worker already collides
with the static-page project's Astro namespace: the collections `/maps/` HTML
references `/_astro/*.css|js`, which static-page answers 404 (200 only on
`collections.wudessex.workers.dev`), `www` `/api/public/maps` 404s, and
`www` `/maps`, `/wills`, `/wills/` 404 — only `/maps/*` reaches collections
today (root cause verified by the coordinator). Collections needs a
collision-free namespace so same-domain `www` routing can serve pages,
assets, and browser APIs without ever matching static-page's `/_astro/*` or
`/api/*`, while `collections.wudessex.workers.dev` keeps working unchanged.

## What Changes

- **Namespaced assets**: `astro.config.mjs` sets `site` to
  `https://www.essexfamilyresearch.org` and `build.assets` to
  `collections/_astro`, so emitted CSS/JS/chunks live at
  `/collections/_astro/*` (build output verified: no `dist/client/_astro`).
- **Namespaced favicons**: `public/favicon.svg|ico` move to
  `public/collections/`; every page link updates so no browser reference to
  `/favicon.*` remains.
- **Namespaced browser API**: thin route wrappers under
  `src/pages/collections/api/` for the ten browser-facing endpoints
  (public maps/wills lists + detail, blurred preview, member map
  image/download, wills search/facets/pdf), each reusing the exact same
  handlers as the legacy routes with `prerender = false`. Client code
  (`src/lib/wills/contracts.ts`, `src/scripts/maps/main.ts`) switches to
  `/collections/api/...`. Legacy `/api/*` routes stay untouched for service
  bindings, platform calls, and CI health.
- **Canonical pages and middleware**: `/maps/` and `/wills/` are canonical;
  `src/middleware.ts` (logic in a pure helper in `src/lib/routing.ts`)
  308-redirects exact `/maps` and `/wills` with the query string preserved,
  and fail-closed 404s `/collections/api/admin*`, `/collections/api/docs*`,
  `/collections/api/health*`, `/collections/admin*`, `/collections/docs*`.
- **Security headers**: middleware adds a strict same-origin CSP, nosniff,
  and `Referrer-Policy: strict-origin-when-cross-origin` to SSR/API responses
  that do not already set their own (the Scalar docs page keeps its CSP);
  `public/_headers` covers static `/collections/*`, `/maps/*`, `/wills/*`
  responses. No CORS headers, no cookies.
- **Head/nav**: canonical links and Open Graph tags on both pages; nav/brand
  hrefs become `/maps/` and `/wills/`.
- **Contract fix**: `willIdFromRequest` accepts both `/api/wills/{id}/pdf`
  and `/collections/api/wills/{id}/pdf`.
- **OpenAPI anti-drift**: the ten namespace operations are documented and
  `realOperations()` additionally enumerates `src/pages/collections/**`.
- **Docs**: `docs/same-domain-routing.md` records the exact six Cloudflare
  Routes to apply later (by Michael, not by this change), the deploy
  preservation checklist, rollback order, and platform companion
  requirements; `cloudflare.config.ts` gains only a comment pointing there.
- **Tests**: new `tests/unit/same-domain-routing.test.mjs` and
  `tests/e2e/same-domain.spec.ts`; existing e2e mocks move to the namespace.

## Capabilities

### New Capabilities

- `same-domain-routing`: the same-domain namespace contract for collections
  behind `www` — asset/API/page namespace separation from static-page,
  canonical trailing-slash redirects with query preservation, fail-closed
  admin/docs/health blocklist under `/collections`, security-header
  policy for SSR/API responses, and the route-application/deploy/rollback
  sequence.

### Modified Capabilities

None. No requirement under `openspec/specs/` changes: the `api-docs`
accuracy/anti-drift requirement already covers every real API route, and the
new namespace routes are documented under it without altering the rule.

## Impact

- Expected risk: **Critical**, classified deterministically from the diff
  (`astro.config.mjs` and `cloudflare.config.ts` are delivery-policy files),
  which mandates the Full CI Suite, Critical review, independent QA, and the
  owner-authorized manual merge — this change opens a PR only.
- Security boundaries: admin, Scalar docs, and health are unreachable via
  the `www` namespace (no routes + middleware blocklist) while legacy
  `/api/admin` and `/api/docs` remain Admin-assertion-gated on workers.dev;
  strict CSP with no `unsafe-eval`/wildcards, no `Access-Control-Allow-Origin`,
  no cookies set (cookie review: collections sets none, so none are widened).
- Compatibility: platform must forward signed identity headers on
  `/collections/api/wills/*`, `/collections/api/maps/*` and on `/maps/`,
  `/wills/` (today's contract says `/api/wills/*`) — cross-repo,
  unverified; sign-in `returnTo` keeps `/maps` and `/wills` and relies on
  the 308 query preservation; static-page must not claim `/collections/*`.
- Out of scope: applying any Cloudflare route, DNS, or dashboard change
  (Michael's gate, documented only); merge and deploy; changes to
  `.github/**`, `scripts/ci/**`, `openspec/config.yaml`; platform/studio or
  static-page repositories; a global `trailingSlash` setting; admin, docs,
  or health routes under `/collections`; database or content migration.
