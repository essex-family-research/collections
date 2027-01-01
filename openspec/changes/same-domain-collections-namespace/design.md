# Design

## Context

Only `www.essexfamilyresearch.org/maps/*` is routed to this Worker today;
everything else on `www` hits static-page, an Astro site that owns `/_astro/*`
and `/api/*` (see proposal.md — Why). The collections `/maps/` HTML therefore
ships asset URLs that 404 on `www`, and `/api/public/maps`, `/maps`, `/wills`
404 outright. On `collections.wudessex.workers.dev` everything already works
because the whole Worker is at the host root. Constraints: same-origin CSP
(no third-party origins), legacy `/api/*` contracts used by service bindings,
platform identity headers, and CI health must not move; Cloudflare route
configuration is dashboard-managed and applies only on deploy by the owner —
this repository cannot assume any automation that applies routes, so route
application is a recorded owner gate, not a step of this change.

## Goals / Non-Goals

**Goals:** a namespace in which every browser-visible collection URL
(`pages`, assets, favicons, APIs) is collision-free for `www` routing while
workers.dev keeps working; canonical `/maps/` `/wills/` URLs; fail-closed
denial of admin/docs/health under the namespace; strict same-origin security
headers; documented, testable route/rollback sequence.

**Non-Goals:** applying or automating Cloudflare routes/DNS; changing the
platform or static-page repositories; a global `trailingSlash` config;
moving or altering legacy `/api/admin`, `/api/docs`, `/api/health`; any
database or content migration; cookies or CORS (there are none).

## Decisions

### Namespace shape: `/collections/*` for assets/API, `/maps/`, `/wills/` for pages

Pages keep their user-facing URLs (`/maps/`, `/wills/`) because they are
already the sign-in `returnTo` contract and the routed prefix; everything
that could collide with static-page moves under `/collections/`: assets
(`/collections/_astro/*`), favicons (`/collections/favicon.*`), and browser
APIs (`/collections/api/*`). The six www routes that later enable this are
exact-path routes plus `/*` children of `/maps`, `/wills`, `/collections` —
never `/maps*`, which as a pattern would also capture unrelated paths such
as `/mapsXYZ` that static-page still owns.

### Assets via `build.assets: 'collections/_astro'`, not `assetsPrefix`

`build.assets` is a same-origin relative directory, so the same build serves
workers.dev and `www` correctly and stays inside `script-src 'self'`.
`assetsPrefix` requires a scheme+host, which would hard-code `www` into the
build, break workers.dev, and violate same-origin CSP — rejected. If Astro
rejects a slash in `build.assets`, that is recorded as a blocker with build
evidence rather than silently keeping `/_astro` (per the project rule on
recording platform limitations as blockers).

### Browser API namespace via thin wrappers over the same handlers

`src/pages/collections/api/**` files are one-to-one copies of the legacy
thin-wrapper pattern (`prerender = false`, same service/handler import, same
env adaptation), so behavior cannot diverge: the handler code stays single-
sourced in `src/lib/**`. Legacy `/api/*` routes remain byte-for-byte
untouched for service bindings, platform callers, and CI health probes.
Admin, Scalar docs, and health are deliberately NOT mirrored into the
namespace; the middleware blocklist 404s them fail-closed even though no
route exists.

### Client switch, auth contract unchanged

`SEARCH_ENDPOINT`, `FACETS_ENDPOINT`, `PDF_ENDPOINT_PATH` and
`pdfEndpointUrl` move to `/collections/api/wills/...`; Maps scripts move to
`/collections/api/...`. `WILLS_PAGE_PATH` stays `"/wills"` and the Maps
sign-in `returnTo` stays `"/maps?..."`: the sign-in ticket contract only
allows `/wills` paths today, and the 308 redirect from `/wills` → `/wills/`
and `/maps` → `/maps/` preserves the query string, so the platform round-trip
still lands on the exact record. Changing the allowlist would require a
platform companion change — deliberately not done here.

### Redirects and headers in middleware, pure helper for tests

`src/lib/routing.ts` exports pure functions (canonical redirect target,
blocklist match, security-header values) so unit tests exercise them without
a server. `src/middleware.ts` applies them: 308 for exact `/maps`/`/wills`
only when the route is not being prerendered (`context.isPrerendered` guard
keeps the build-time `/wills` prerender from emitting a redirect page), 404
for the blocklist, then post-`next()` header application that never
overwrites an existing CSP/Cache-Control/Referrer-Policy (the Scalar docs
page keeps its own stricter values) and never adds CORS. No global
`trailingSlash` — it would 308 API routes and break contracts.

### Prerendered `/wills` and static coverage via `_headers`

`/wills` is a prerendered shell, so at runtime it is served by the asset
layer, not middleware: the slashless 308 comes from Workers assets
`html_handling` (`auto-trailing-slash` default) and its CSP/nosniff come
from `public/_headers` (copied to `dist/client/_headers`). This is verified
empirically against `astro preview` (same `@cloudflare/vite-plugin` runtime
as production); what preview cannot prove — the exact `www` behaviour after
the six dashboard routes are applied — is recorded as a post-application
smoke item, not assumed.

### Routes documented, never active in `cloudflare.config.ts`

Adding the six routes as config keys would apply them on the next Workers
Builds deploy — which is the production deploy gate owned by Michael. The
repository therefore records the exact route list, preservation checklist
and rollback order in `docs/same-domain-routing.md` and only a pointer
comment in `cloudflare.config.ts`.

### OpenAPI anti-drift extended to the namespace

`realOperations()` enumerates both `src/pages/api/**` and
`src/pages/collections/**`; the ten namespace operations are added to
`openapi.json` as copies of the legacy definitions with summaries noting
the browser same-domain namespace, keeping the existing "spec matches real
routes exactly" requirement true across both trees.

## Risks / Trade-offs

- [Platform does not yet forward identity headers on
  `/collections/api/wills/*`, `/collections/api/maps/*`, or `/maps`,
  `/wills`] → member features on `www` fail closed (401) until the platform
  companion lands; mitigation: documented as an explicit pre-route-
  application gate in `docs/same-domain-routing.md`; legacy workers.dev
  paths keep working meanwhile.
- [`build.assets` rejects a nested path in some Astro version] → build
  fails loudly; mitigation: discovered during local gates, recorded as a
  blocker with evidence rather than shipped silently.
- [`html_handling`/`_headers` differences between preview and production] →
  mitigation: verified in preview (workerd-compatible plugin), plus the
  post-route-application smoke checklist covers `/wills` 308 and one
  `/collections/_astro` asset on real `www`.
- [Strict CSP breaks the PDF viewer or catalogue pages] → mitigation: e2e
  spec fails on any console CSP violation while rendering styled Maps and
  Wills at three viewports.
- [Critical delivery-policy files (`astro.config.mjs`,
  `cloudflare.config.ts`) change] → auto-merge is blocked by design;
  mitigation: owner-authorized manual merge with Critical review and
  independent QA after all gates pass.

## Migration Plan

1. Merge this PR (owner gate — Critical, never auto-merged) and let
   Workers Builds deploy `collections`.
2. Verify workers.dev: `/maps/`, `/wills/`, a `/collections/_astro` asset,
   a `/collections/api/*` endpoint, and legacy `/api/health` all still work.
3. Only then Michael applies the six dashboard routes (exact list in
   `docs/same-domain-routing.md`); repository config is untouched.
4. Smoke `www`: `/maps/`, `/wills/`, one `/collections/_astro` asset, one
   `/collections/api` endpoint, and `/maps`/`/wills` 308s; re-verify the six
   routes after every future deploy (preservation checklist in the doc).
5. Rollback: remove the six routes first (`www` immediately falls back to
   static-page), then revert the PR and redeploy; no data migration is
   involved in either direction.
