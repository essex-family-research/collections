# Design

## Context

See `proposal.md`. `collections` has an Astro starter, Node tests, Playwright, and installed but unused PDF.js 6.5.438. The React/Tailwind mockup contains sample rows and fake PDF generation. Platform sign-in uses host-only cookies and verifies `OWNER`/`MEMBER` through `editorial-studio`. CI and deployment activation blockers are documented in `docs/ci/overview.md`.

## Goals / Non-Goals

**Goals:** fast public discovery, repeatable Neon ranking, accessible PDF.js client, precise cross-repo contract.

**Non-Goals:** implementing platform auth/R2/routing in this repository, a second Better Auth integration, OCR, importing mockup data as real records.

## Decisions

### Ownership and routing

Choose model B. Collections owns prerendered `/wills`, public `/api/wills/search`, public `/api/wills/facets`, its catalogue read model, and client viewer. Platform owns `/api/wills/:id/pdf`, session verification, private ID-to-R2-key mapping, and same-hostname route entry in a **separate change**. Platform work is an external blocker, not a task of this change. Ingress delegates the three public routes to collections and retains the PDF path; exact path matching prevents prefix collision. Verify Cloudflare route/Service Binding support on the actual account. Fallback: platform-side reverse proxy for public routes. Do not broaden cookie scope. Platform chrome is outside this change; mockup Maps/Learning links need real destinations or removal.

### Public API contract

`GET /api/wills/search` accepts `q`, `parish`, `archive`, `century`, `sort`, `cursor`, `limit`, or an exact opaque `id` lookup; responds `{items,nextCursor,total}`. The `id` lookup is mutually exclusive with all other search parameters, returns at most one published item, and returns an empty result for unknown or unpublished IDs. This lets any shareable Will detail resolve without adding another ingress route. Default limit 24, maximum 48; trimmed Unicode `q` maximum 120 characters. Sort accepts `relevance`, `surname-az`, `surname-za`, `year-asc`, `year-desc`; default relevance with nonempty query, surname otherwise. Year and uncertain archival fields are nullable; unknown year sorts last and does not match a numbered century. Items include opaque ID and approved public fields plus `hasPdf`, never R2 key. `total` counts published matches only. `GET /api/wills/facets` returns published parish/archive/century values and counts, including unknown year, separate from each search call.

Use an opaque base64url keyset cursor carrying catalogue revision, query/filter/sort fingerprint, and last sort keys/ID. Validate every field; reject mismatched or expired revision with 400. Keep a published revision immutable during pagination and retain its predecessor briefly. Malformed `q`/filter/sort/limit/cursor returns JSON `{error:{code,message}}` with 400; rate limit returns 429; Neon outage returns 503. Until distributed edge limits, database role/privacy checks, and platform routing are verified, both API routes fail closed with uncached 503 even if a database URL is configured. Enabling public queries requires an explicit `WILLS_PUBLIC_CATALOGUE_ENABLED=true` runtime binding after those release prerequisites are satisfied; the per-isolate limiter is only a secondary guard, never sufficient proof of distributed rate limiting. No SQL/private fields in errors. Public search uses at most 60-second shared cache TTL, facets at most five minutes. Bound per-IP requests, candidate rows, query time, and DB concurrency using verified available controls; if unavailable, document cost evidence before production.

### Frontend and URL state

Port the mockup to Astro HTML/CSS and small vanilla TypeScript modules; avoid adding React, Tailwind, or lucide. Use local SVG icons and system fonts, no remote Google Fonts import. Use CSS `env(safe-area-inset-top, 0px)`. Preserve suggestion chips, copy reference, grid/list, filters, and detail; replace fake PDF. Use `/wills?will=<id>&q=...` for shareable detail and sign-in return, preserving filters/sort and browser Back behavior. Only allow validated same-origin `/wills` return paths. Add pagination for large datasets. Lazy-load PDF.js viewer/worker only on View and test its CSP in preview.

### Data and ranking

Expose a public `wills_catalogue` projection and keep R2 keys in separate `wills_documents` mapping; collections' read role must lack SELECT on private mapping. Stable UUIDs are assigned once by approved source manifest; re-import matches source ID (archive, normalized reference, source record ID), never mutable display text. Reject ambiguous duplicates. Require source ID, surname, state; firstName, year, parish, occupation, county, archive, reference may be null. Only `published` rows enter results, totals, facets. Compute century as `(year-1)/100+1` for positive years; invalid/unknown is null. Do not infer geography from mockup examples.

Score exact normalized reference/full name first, then exact surname/first name, prefixes, field tokens, and trigram near matches. Fuzzy matching requires at least four characters; a one-edit typo must put intended fixture in top five after stronger matches. Use btree/`pg_trgm` indexes based on EXPLAIN evidence. Acceptance benchmark: representative 10k-row dev fixture, 50 fixed queries, zero golden-ranking failures, p95 server search <= 800 ms; record environment and methodology. Changing threshold requires reviewed evidence.

### External PDF contract and observability

Collections expects same-origin `GET/HEAD /api/wills/:id/pdf?download=0|1`. Originals live in private R2 bucket `essex-archives` under `wills/`. Platform authenticates before ID lookup: 401 anonymous, 403 forbidden, 404 unknown/unlinked, 503 auth/R2 unavailable; generic errors reveal no key. Each range request checks session. Platform contract must cover single start/end, open-ended and suffix ranges, HEAD, 206/416, multi-range rejection, `If-Range`/conditional behavior, timeout, abort, safe inline/attachment filename, `nosniff`, and private no-store headers. No browser-direct R2. Audit legacy `media/astro-public/wills/` exposure and remediate in owning service before release. Structured logs/metrics record latency, status, denials, 429/503 and usage without query text, PII, or keys.

Use existing Node unit and Playwright tests; DB integration uses local PostgreSQL or disposable Neon dev branch, never Production credentials in PR CI. If safe DB test service is unavailable, mark required integration gate blocked. Measure session-check latency across PDF.js ranges; never cache permission across users.

## Risks / Trade-offs

- [Platform work outside this repo] -> Track its change URL/commit and contract evidence as an external dependency; never claim this change delivers PDF authorization.
- [High/Critical CI fails closed] -> Before first such PR, delivery-policy owners must establish trusted independent QA, server-enforced protected `main`/required checks, and verify merge guard/Auto-Merge. No bypass or policy change in this feature.
- [Cloudflare activation unverified] -> Owner verifies scoped credentials, Worker/domain mapping, Workers Builds, routing, version history, and plan/billing before production; record unsupported capabilities as blockers.
- [Public media path may expose Wills] -> Owning service removes public access or relocates objects and proves anonymous denial.
- [Search cost/cursor churn] -> Cap work, pin revision, benchmark queries and retain prior revision briefly.

## Migration Plan

1. Resolve CI blockers through approved delivery work; verify Cloudflare/routing and platform companion change. These are prerequisites for High/Critical PR merge and production cutover.
2. On Neon dev, test expand-only schema, least-privilege grants, importer and rollback. Production order: schema -> import unpublished -> verify keys/privacy and distributed edge limits -> publish revision -> enable `WILLS_PUBLIC_CATALOGUE_ENABLED=true` and expose route. Keep recovery separate from app rollback.
3. Integrate collections UI/search/viewer with fixtures, then platform preview contract. Run relevance, accessibility, security, range and same-origin e2e checks.
4. Classify actual diff, run all gates, merge exact checked commit with `scripts/ci/merge-pr.mjs` only when guards allow it. Verify production via `scripts/ci/verify-production.mjs` plus search and authorized/anonymous PDF probes. Use `scripts/ci/rollback.mjs` only if its safety guards pass.
