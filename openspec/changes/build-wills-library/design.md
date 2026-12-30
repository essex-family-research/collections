# Design

## Context

See `proposal.md`. `collections` has an Astro starter, Node tests, Playwright, and installed but unused PDF.js 6.5.438. The React/Tailwind mockup contains sample rows and fake PDF generation. Platform sign-in uses host-only cookies and verifies `OWNER`/`MEMBER` through `editorial-studio`. CI and deployment activation blockers are documented in `docs/ci/overview.md`.

## Goals / Non-Goals

**Goals:** fast public discovery, repeatable Neon ranking, accessible PDF.js client, precise cross-repo contract.

**Non-Goals:** implementing platform auth/R2/routing in this repository, a second Better Auth integration, OCR, importing mockup data as real records.

## Decisions

### Ownership and routing

Pilot ownership (Michael-approved, 2026-12-29): collections owns prerendered `/wills`, `/api/wills/search`, `/api/wills/facets`, **and** `GET/HEAD /api/wills/:id/pdf`, its catalogue read model (`public.wills_catalogue`, `public.wills_revisions`), its private document mapping (`collections.wills_documents`, migration `002_collections_schema.sql`), and the client viewer. The platform owns member identity: it signs `x-essex-identity`/`x-essex-signature` (HMAC-SHA256 over `"v1." + header`, audience `collections-wills`, ≤60 s lifetime, single-use 16-128 char nonce) and injects them on same-host `/wills` and `/api/wills/*` traffic, exactly as specified in the companion contract `docs/wills-identity-contract.md`. That signing work happens in the platform repo (**separate change**; external dependency, not a task of this change). Collections verifies identity fail-closed with WebCrypto (`src/lib/wills/server/identity.ts`); a direct host request without a valid signed header is always 401. Collections never builds presigned URLs and never logs or returns an R2 key. Ingress delegates the Wills routes to collections; exact path matching prevents prefix collision. Verify Cloudflare route/Service Binding support on the actual account. Fallback: platform-side reverse proxy for the routes. Do not broaden cookie scope. Platform chrome is outside this change; mockup Maps/Learning links need real destinations or removal.

### Public API contract

`GET /api/wills/search` accepts `q`, `parish`, `archive`, `century`, `sort`, `cursor`, `limit`, or an exact opaque `id` lookup; responds `{items,nextCursor,total}`. The `id` lookup is mutually exclusive with all other search parameters, returns at most one published item, and returns an empty result for unknown or unpublished IDs. This lets any shareable Will detail resolve without adding another ingress route. Default limit 24, maximum 48; trimmed Unicode `q` maximum 120 characters. Sort accepts `relevance`, `surname-az`, `surname-za`, `year-asc`, `year-desc`; default relevance with nonempty query, surname otherwise. Year and uncertain archival fields are nullable; unknown year sorts last and does not match a numbered century. Items include opaque ID and approved public fields plus `hasPdf`, never R2 key. `total` counts published matches only. `GET /api/wills/facets` returns published parish/archive/century values and counts, including unknown year, separate from each search call.

Use an opaque base64url keyset cursor carrying catalogue revision, query/filter/sort fingerprint, and last sort keys/ID. Validate every field; reject mismatched or expired revision with 400. Keep a published revision immutable during pagination and retain its predecessor briefly. Malformed `q`/filter/sort/limit/cursor returns JSON `{error:{code,message}}` with 400; rate limit returns 429; Neon outage returns 503. Both routes are member-only: after the flag check, a verified signed identity is required **before** input parsing, rate-limit accounting, and any database lookup; a missing/invalid identity returns uncached 401, and success bodies are `Cache-Control: private, no-store`. Until the flag is on, both routes fail closed with uncached 503 even if a database URL is configured. Enabling the endpoints requires an explicit `WILLS_CATALOGUE_ENABLED=true` runtime binding (only the exact string `true` enables; `cloudflare.config.ts` has carried `true` since Michael enabled the flag 2026-12-30) after the release prerequisites are satisfied; the per-isolate limiter is only a secondary guard, never sufficient proof of distributed rate limiting. Guest metadata stays closed even with the flag on. No SQL/private fields in errors. Public search uses at most 60-second shared cache TTL, facets at most five minutes. Bound per-IP requests, candidate rows, query time, and DB concurrency using verified available controls; if unavailable, document cost evidence before production.

### Frontend and URL state

Port the mockup to Astro HTML/CSS and small vanilla TypeScript modules; avoid adding React, Tailwind, or lucide. Use local SVG icons and system fonts, no remote Google Fonts import. Use CSS `env(safe-area-inset-top, 0px)`. Preserve suggestion chips, copy reference, grid/list, filters, and detail; replace fake PDF. Use `/wills?will=<id>&q=...` for shareable detail and sign-in return, preserving filters/sort and browser Back behavior. Only allow validated same-origin `/wills` return paths. Add pagination for large datasets. Lazy-load PDF.js viewer/worker only on View and test its CSP in preview.

### Data and ranking

Expose the member-visible `public.wills_catalogue` projection and keep R2 keys in the separate `collections.wills_documents` mapping (migration 002); the reader role must lack SELECT on the private mapping, no role has DELETE, and `REVOKE ... FROM PUBLIC` applies to the collections schema. DOCX originals import with `state='held'` and are never served. Stable UUIDs are assigned once by approved source manifest; re-import matches source ID (archive, normalized reference, source record ID), never mutable display text. Reject ambiguous duplicates. Require source ID, surname, state; firstName, year, parish, occupation, county, archive, reference may be null. Only `published` rows enter results, totals, facets. Compute century as `(year-1)/100+1` for positive years; invalid/unknown is null. Do not infer geography from mockup examples.

Score exact normalized reference/full name first, then exact surname/first name, prefixes, field tokens, and trigram near matches. Fuzzy matching requires at least four characters; a one-edit typo must put intended fixture in top five after stronger matches. Use btree/`pg_trgm` indexes based on EXPLAIN evidence. Acceptance benchmark: representative 10k-row dev fixture, 50 fixed queries, zero golden-ranking failures, p95 server search <= 800 ms; record environment and methodology. Changing threshold requires reviewed evidence.

### External PDF contract and observability

Collections serves same-origin `GET/HEAD /api/wills/:id/pdf?download=0|1` itself (`src/lib/wills/server/document.ts`, thin route wrapper under `src/pages/api/wills/[id]/pdf.ts`). Originals live in private R2 bucket `essex-archives` under `wills/`, read only through the Worker `ARCHIVES` binding. Enforcement order is fixed and fail-closed: flag off => 503; identity unverified => 401 **before any lookup** (direct host included); rate limit => 429; non-UUID => 400; missing `WILLS_MEDIA_DATABASE_URL` or `ARCHIVES` => 503; database nonce claim (replay => 401, claim store down => 503); then the ID lookup reads the media view `collections.wills_media_documents` (migration 003; the view performs the published JOIN as its owner, so the media role holds no catalogue/documents table grant, legacy grants revoked by migration 004); unknown, unpublished, or `held` rows (DOCX originals import as held) => 404; generic errors reveal no key. Byte serving covers single start/end, open-ended, and suffix ranges (206), `If-None-Match` => 304, HEAD with headers only, unsatisfiable/malformed/multi-range => 416 with `Content-Range: bytes */size`, safe inline/attachment filename from the stored name, stored mime (pdf/jpg) as Content-Type, `nosniff`, `Accept-Ranges: bytes`, and `Cache-Control: private, no-store`. No presigned URLs, no browser-direct R2. Every access emits one audit line `{event:"wills_document_access", sub, willId, status, range}` — never the key, never query text or PII. Audit legacy `media/astro-public/wills/` exposure and remediate in owning service before release. Structured logs/metrics record latency, status, denials, 429/503 without keys.

Use existing Node unit and Playwright tests; DB integration uses local PostgreSQL or disposable Neon dev branch, never Production credentials in PR CI. If safe DB test service is unavailable, mark required integration gate blocked. Measure session-check latency across PDF.js ranges; never cache permission across users.

## Risks / Trade-offs

- [Platform work outside this repo] -> Track its change URL/commit and contract evidence as an external dependency; never claim this change delivers PDF authorization.
- [High/Critical CI fails closed] -> Before first such PR, delivery-policy owners must establish trusted independent QA, server-enforced protected `main`/required checks, and verify merge guard/Auto-Merge. No bypass or policy change in this feature.
- [Cloudflare activation unverified] -> Owner verifies scoped credentials, Worker/domain mapping, Workers Builds, routing, version history, and plan/billing before production; record unsupported capabilities as blockers.
- [Public media path may expose Wills] -> Owning service removes public access or relocates objects and proves anonymous denial.
- [Search cost/cursor churn] -> Cap work, pin revision, benchmark queries and retain prior revision briefly.

## Migration Plan

1. Resolve CI blockers through approved delivery work; verify Cloudflare/routing and platform companion change. These are prerequisites for High/Critical PR merge and production cutover.
2. On Neon dev, test expand-only schema, least-privilege grants, importer and rollback. Production order: schema -> import unpublished -> verify keys/privacy and distributed edge limits -> publish revision -> verify platform identity signing against `docs/wills-identity-contract.md` -> enable `WILLS_CATALOGUE_ENABLED=true` and expose routes. The pilot originally shipped flag OFF (historical; Michael enabled the flag 2026-12-30). Keep recovery separate from app rollback.
3. Integrate collections UI/search/viewer with fixtures, then platform preview contract. Run relevance, accessibility, security, range and same-origin e2e checks.
4. Classify actual diff, run all gates, merge exact checked commit with `scripts/ci/merge-pr.mjs` only when guards allow it. Verify production via `scripts/ci/verify-production.mjs` plus search and authorized/anonymous PDF probes. Use `scripts/ci/rollback.mjs` only if its safety guards pass.
