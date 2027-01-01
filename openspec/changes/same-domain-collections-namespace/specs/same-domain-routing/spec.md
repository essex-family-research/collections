# Spec Delta

## Purpose

Defines how the collections Worker serves same-domain `www` traffic without
ever colliding with static-page's `/_astro/*` and `/api/*` namespaces:
namespaced assets, favicons and browser APIs, canonical page redirects, a
fail-closed `/collections` blocklist, security headers, and the route
application and rollback sequence.

## ADDED Requirements

### Requirement: Namespaced static assets

The build SHALL emit every Astro-generated asset (CSS, JS, and worker
chunks) under `/collections/_astro/*`, SHALL NOT emit a top-level
`/_astro/` directory, and page HTML SHALL reference only namespaced asset
URLs. Favicons SHALL live under `/collections/` with no remaining browser
reference to `/favicon.svg` or `/favicon.ico`.

#### Scenario: Build output is namespaced

- **WHEN** a production build completes
- **THEN** `dist/client/collections/_astro/` exists, `dist/client/_astro/`
  does not exist, and emitted page HTML references `/collections/_astro/`

#### Scenario: Favicons are namespaced

- **WHEN** any page's HTML is served
- **THEN** its icon links point at `/collections/favicon.svg` and
  `/collections/favicon.ico`, and no link points at `/favicon.*`

### Requirement: Browser API namespace

The ten browser-facing endpoints (public maps and wills list/detail, blurred
preview, member map image/download, wills search/facets/pdf) SHALL be
available under `/collections/api/*`, running the exact same handlers as the
legacy `/api/*` routes, and browser code SHALL call only the namespaced
paths. Legacy `/api/*` routes SHALL remain unchanged for service bindings,
platform calls, and CI health.

#### Scenario: Namespaced endpoint behaves like the legacy route

- **WHEN** a request reaches `/collections/api/public/maps` or
  `/collections/api/wills/{id}/pdf`
- **THEN** it is handled by the same service/handler logic as the legacy
  route, with `GET` and (for pdf) `HEAD` supported

#### Scenario: Browser code never requests the legacy namespace

- **WHEN** Maps or Wills page scripts fetch data, images, downloads or PDFs
- **THEN** every request URL starts with `/collections/api/` and none starts
  with bare `/api/`

#### Scenario: Legacy routes keep serving non-browser callers

- **WHEN** `/api/health`, `/api/wills/search` or other legacy routes are
  requested
- **THEN** their behavior and contracts are unchanged

### Requirement: Canonical page redirects

`/maps/` and `/wills/` SHALL be the canonical page URLs. Requests to the
exact slashless forms `/maps` and `/wills` SHALL receive a 308 redirect to
the trailing-slash form with the query string preserved, without introducing
a global `trailingSlash` setting that would affect API routes.

#### Scenario: Slashless Maps redirects with query

- **WHEN** a client requests `/maps?q=1`
- **THEN** the response is 308 with `Location: /maps/?q=1`

#### Scenario: Slashless Wills redirects with query

- **WHEN** a client requests `/wills?q=martha&will=abc`
- **THEN** the response is 308 with `Location: /wills/?q=martha&will=abc`

#### Scenario: Canonical URLs are served directly

- **WHEN** a client requests `/maps/` or `/wills/`
- **THEN** the page responds normally with no redirect loop

### Requirement: Fail-closed collections blocklist

Requests under the `www` namespace for admin, docs, or health surfaces
SHALL be explicitly 404: `/collections/api/admin*`, `/collections/api/docs*`,
`/collections/api/health*`, `/collections/admin*`, and
`/collections/docs*`. No such route files SHALL exist under
`src/pages/collections/`.

#### Scenario: Blocked path returns 404

- **WHEN** a request is made for `/collections/api/admin/wills`,
  `/collections/api/docs`, or `/collections/api/health`
- **THEN** the response is 404 with no catalogue data

#### Scenario: No blocked route files exist

- **WHEN** the route tree under `src/pages/collections/` is enumerated
- **THEN** it contains no admin, docs, or health route files

### Requirement: Security headers on SSR and API responses

Middleware SHALL add to SSR and API responses that do not already set them
a same-origin Content-Security-Policy, `X-Content-Type-Options: nosniff`,
and `Referrer-Policy: strict-origin-when-cross-origin`, and SHALL NOT
override an existing CSP, Referrer-Policy, or Cache-Control value.

#### Scenario: SSR page carries the strict CSP

- **WHEN** `/maps/` is served
- **THEN** its response includes `Content-Security-Policy: default-src
  'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src
  'self' data: blob:; connect-src 'self'; worker-src 'self' blob:;
  font-src 'self' data:; object-src 'none'; base-uri 'self';
  frame-ancestors 'none'; form-action 'self'` with no `unsafe-eval` and no
  wildcard source, plus nosniff and
  `Referrer-Policy: strict-origin-when-cross-origin`

#### Scenario: A route's own headers are preserved

- **WHEN** `/api/docs` responds with its own Content-Security-Policy and
  Referrer-Policy, and `/api/health` responds with `Cache-Control:
  no-store`
- **THEN** middleware leaves all three values unchanged

### Requirement: No CORS or cookie surface

The system SHALL NOT emit any CORS header (never
`Access-Control-Allow-Origin`) on any response, and SHALL NOT set cookies,
since all traffic is same-origin and collections sets none today.

#### Scenario: No CORS surface appears

- **WHEN** any collections response is inspected
- **THEN** no `Access-Control-Allow-Origin` header is present

#### Scenario: No cookies are set

- **WHEN** any collections response is inspected
- **THEN** no `Set-Cookie` header is present

### Requirement: Static responses covered by `_headers`

Static responses under `/collections/*`, `/maps/*`, and `/wills/*` SHALL
receive CSP and `X-Content-Type-Options: nosniff` from a deployed
`_headers` file present in the build output.

#### Scenario: Static responses are covered by `_headers`

- **WHEN** the build output is inspected
- **THEN** `dist/client/_headers` exists and covers `/collections/*`,
  `/maps/*`, and `/wills/*` with CSP and nosniff

### Requirement: Exact route list documented and never activated

The six Cloudflare Routes that later point `www` at this Worker SHALL be
documented exactly as owner-applied dashboard configuration, and this
repository SHALL NOT activate them: `cloudflare.config.ts` may carry only a
comment pointing at the document, never route keys.

#### Scenario: Exact route list documented

- **WHEN** `docs/same-domain-routing.md` is read
- **THEN** it contains exactly `www.essexfamilyresearch.org/maps`,
  `www.essexfamilyresearch.org/maps/*`, `www.essexfamilyresearch.org/wills`,
  `www.essexfamilyresearch.org/wills/*`,
  `www.essexfamilyresearch.org/collections`, and
  `www.essexfamilyresearch.org/collections/*`, explains the broader
  `/maps*` wildcard as forbidden (it would match unrelated paths such as
  `/mapsXYZ`), and contains no `www.essexfamilyresearch.org/maps*` pattern

#### Scenario: Repository does not activate routes

- **WHEN** `cloudflare.config.ts` is read
- **THEN** it contains no route entries, only a comment pointing at
  `docs/same-domain-routing.md`

### Requirement: Preservation checklist and rollback order documented

The route document SHALL include the post-deploy preservation checklist
(re-verify the six routes, smoke `/maps/`, `/wills/`, one
`/collections/_astro` asset and one `/collections/api` endpoint), the
rollback order (remove the six routes first so `www` falls back to
static-page, then revert the code), and the sequence: merge and deploy
collections first, verify workers.dev, only then apply routes, then smoke
`www`.

#### Scenario: Rollback removes routes before code

- **WHEN** the rollback section of `docs/same-domain-routing.md` is read
- **THEN** it directs removing the six routes before reverting the PR, and
  states that no data migration is involved

#### Scenario: Application sequence is gated

- **WHEN** the sequence section is read
- **THEN** route application happens only after merge, deploy, and
  workers.dev verification of `/maps/`, `/wills/`, `/collections/*`

### Requirement: OpenAPI covers the namespace without drift

The OpenAPI document SHALL describe all ten `/collections/api/*` operations
with the same definitions as their legacy counterparts, and the anti-drift
unit test SHALL enumerate `src/pages/collections/**` in addition to
`src/pages/api/**`, failing when any namespace route is undocumented or any
documented namespace operation does not exist.

#### Scenario: Namespace route added without docs fails CI

- **WHEN** a route is added under `src/pages/collections/` without an
  OpenAPI entry or reasoned omission
- **THEN** the unit test suite fails

#### Scenario: Documented namespace operation removed from code

- **WHEN** a documented `/collections/api/*` operation no longer has a route
- **THEN** the unit test suite fails
