# Tasks

## 1. Namespace configuration and static assets

- [x] 1.1 Set `site` to `https://www.essexfamilyresearch.org` and
  `build.assets` to `collections/_astro` in `astro.config.mjs`; verify by
  running `npm run build` and confirming `dist/client/collections/_astro/*`
  exists, no `dist/client/_astro` directory exists, and emitted page HTML
  references `/collections/_astro/` (if Astro rejects the slash, stop and
  record the build error as a blocker with evidence).
- [x] 1.2 Move `public/favicon.svg` and `public/favicon.ico` to
  `public/collections/` and update every link in `index.astro`,
  `maps.astro`, `wills.astro`; verify by grep that no `/favicon` reference
  outside `/collections/` remains in `src/` and that built HTML links
  `/collections/favicon.svg|ico`.
- [x] 1.3 Add `public/_headers` giving CSP + nosniff to `/collections/*`,
  `/maps/*`, `/wills/*`; verify it lands at `dist/client/_headers` after
  `npm run build` and that `npm run bundle:validate` still passes.

## 2. Browser API namespace

- [x] 2.1 Create the ten thin wrappers under `src/pages/collections/api/`
  (public maps list/detail/blurred, public wills list/detail, map
  image/download, wills search/facets/pdf) importing the exact legacy
  handlers with `export const prerender = false`; verify `npm run
  typecheck` passes and each file exports the same HTTP methods as its
  legacy counterpart (GET, plus HEAD for pdf).
- [x] 2.2 Switch client endpoints to the namespace in
  `src/lib/wills/contracts.ts` (SEARCH/FACETS/PDF endpoints and
  `pdfEndpointUrl`) and `src/scripts/maps/main.ts` (fetch/image/download/
  blurred URLs and comments), keeping `WILLS_PAGE_PATH` and the `/maps`
  sign-in `returnTo` unchanged; update the path expectations in
  `tests/unit/wills-contracts.test.mjs` and
  `tests/unit/wills-page-api.test.mjs`; verify `npm run test:unit` passes.
- [x] 2.3 Extend `willIdFromRequest` in
  `src/lib/wills/server/document.ts` to accept both
  `/api/wills/{id}/pdf` and `/collections/api/wills/{id}/pdf`; verify
  `npm run test:unit` passes including a new namespace-path case added to
  `tests/unit/wills-document.test.mjs`.
- [x] 2.4 Add the ten `/collections/api/*` operations to
  `src/lib/api-docs/openapi.json` (same definitions as legacy, summary
  noting the browser same-domain namespace) and extend `realOperations()`
  in `tests/unit/api-docs.test.mjs` to enumerate
  `src/pages/collections/**`; verify the anti-drift test passes both ways
  via `npm run test:unit`.

## 3. Route documentation

- [x] 3.1 Create `docs/same-domain-routing.md` with the root cause, the
  exact six dashboard routes for later owner application, why `/maps*` is
  forbidden, the deploy preservation checklist, the rollback order
  (routes first, then code), the merge→deploy→verify→routes→smoke
  sequence, platform companion requirements (identity headers, 308 query
  preservation, static-page must not claim `/collections/*`), the
  CORS/CSP/cookie review, and admin/docs/health reachability; verify the
  file contains all six exact route strings and no
  `www.essexfamilyresearch.org/maps*` pattern.
- [ ] 3.2 Add a comment in `cloudflare.config.ts` pointing to
  `docs/same-domain-routing.md` with the exact route list, adding no
  route keys; verify `npm run build` still succeeds and a grep shows the
  six routes appear only in the doc and the comment, never as config
  entries.

## 4. Middleware, canonical redirects, head/nav, security headers

- [x] 4.1 Add pure helpers in `src/lib/routing.ts` (canonical redirect
  target for exact `/maps` and `/wills`, `/collections` blocklist match,
  security-header values including the exact CSP string); verify via unit
  tests that the 308 target preserves the query string, non-matching paths
  return no target, and the blocklist matches admin/docs/health prefixes.
- [x] 4.2 Add `src/middleware.ts` applying 308 redirects (skipped while
  `context.isPrerendered`), fail-closed 404 for the blocklist, and the
  security headers after `next()` without overriding an existing CSP,
  Referrer-Policy, or Cache-Control and without adding CORS; verify
  empirically with `astro preview` + curl that `/maps?x=1` and
  `/wills?x=1` return 308 with the query preserved, `/maps/` and
  `/wills/` return 200, `/collections/api/admin/wills` returns 404, and
  `/api/docs` keeps its own CSP — recording evidence of which mechanism
  serves the prerendered `/wills` 308 and what stays unverified until the
  routes are applied on real Workers.
- [x] 4.3 Add canonical links and og:url/og:type/og:title/og:description
  to `maps.astro` and `wills.astro`, point nav/brand hrefs at `/maps/` and
  `/wills/` (adding `wills.css` anchor styling as needed), keeping
  `/learning`, `/mysteries`, `/community` as-is; verify built HTML for
  both pages contains the canonical URL and namespaced nav hrefs.
- [x] 4.4 Create `tests/unit/same-domain-routing.test.mjs` covering the
  redirect helper, blocklist 404s, filesystem proof that no admin/docs/
  health routes exist under `src/pages/collections`, absence of legacy
  `/api/`, `/_astro`, `/favicon` references in browser sources,
  `astro.config` namespace settings, the exact six documented routes,
  the CSP string (script-src 'self', no unsafe-eval, no wildcard), and no
  `Access-Control-Allow-Origin` in `src/`; verify `npm run test:unit`
  passes.

## 5. Browser verification

- [x] 5.1 Update existing e2e specs to the namespace and canonical paths
  (mocks `**/api/...` → `**/collections/api/...`, `page.goto` to
  `/maps/`/`/wills/` where the test is about the page), keeping explicit
  assertions that `/maps` and `/wills` redirect to the trailing-slash
  forms with query preserved; verify `npm run build && npm run test:e2e --
  tests/e2e/maps.spec.ts tests/e2e/wills-catalogue.spec.ts
  tests/e2e/wills-viewer.spec.ts` passes.
- [x] 5.2 Create `tests/e2e/same-domain.spec.ts` simulating www routing
  via `page.route` interception (only `/maps`, `/maps/`, `/wills`,
  `/wills/`, `/collections/*` reach the server; `/_astro/*`, `/api/*`,
  `/favicon*` are 404-fulfilled and recorded as violations, asserted
  zero), mocking catalogue data at the `/collections/api/*` boundary,
  proving styled Maps and Wills at 1440/834/390 with screenshots to
  `test-results/same-domain-screenshots/`, asserting no console CSP
  violations, and checking `/collections/api/wills/search` guest is
  401/503 (not 404), `/collections/api/admin|docs|health` are 404, and
  `/maps`+`/wills` 308 with query preserved; verify
  `npm run test:e2e -- tests/e2e/same-domain.spec.ts` passes.

## 6. Gates and delivery

- [x] 6.1 Run the full local gate set — `npm ci`, `npm run typecheck`,
  `npm run test:unit`, `npm run openspec:validate`, `npm run build`,
  `npm run bundle:validate`, targeted e2e, and
  `node scripts/ci/classify-risk.mjs --base origin/main --head HEAD` after
  commit; verify every reported gate actually executed successfully (or
  repair at root cause, max 3 CI rounds).
- [x] 6.2 Commit on `feat/same-domain-collections-namespace`, push to
  origin, and open the PR to `main` via `~/.config/github-app/api-org.sh`
  (never `gh`); verify the PR exists and CI check-runs complete on the
  head SHA, repairing failures on the same branch — without merging.

## Workflow follow-up

- Owner-authorized manual merge after Critical review and independent QA
  (auto-merge is blocked for these delivery-policy files by design).
- After merge, verify Workers Builds deploy: workers.dev `/maps/`,
  `/wills/`, a `/collections/_astro` asset, a `/collections/api/*`
  endpoint, and legacy `/api/health` all still work.
- Only then Michael applies the six dashboard routes, followed by the
  `www` smoke list in `docs/same-domain-routing.md`.
- Archive the change (`openspec archive`) after implementation review and
  spec sync.
