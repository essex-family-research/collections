# Design

## Context

See `proposal.md`. This Astro/Cloudflare repo has `openseadragon@6.1.1` and Neon client installed, but no Maps page or Map API. The Maps archive is a React prototype with five hard-coded items and direct image links. The Wills change defines a static shell, dynamic public search, same-host sign-in return and platform-owned private media, but is not yet complete.

## Goals / Non-Goals

**Goals:** public metadata discovery, fast high-resolution member viewing, protected downloads, a catalogue contract ready for automated ingestion, and isolated implementation lanes.

**Non-Goals:** reimplement Better Auth, grant Collections access to private storage keys, or treat prototype metadata as authoritative.

## Decisions

### Routing and ownership

Use a prerendered `/maps` shell with dynamic `/api/maps/search` and `/api/maps/facets` backed by a least-privilege published Neon projection. Store originals and tiles in private R2 bucket `essex-archives` under `maps/`. Keep map asset lookup, session verification and protected tile/original transport in the platform service on the same browser hostname. Collections renders the OpenSeadragon client and safe sign-in return. This mirrors Wills and avoids separate cookies or browser-direct private storage. A collections-owned protected proxy was considered, but duplicates authorization and R2 ownership. Exact route ownership and Cloudflare ingress/Service Binding support must be verified in the actual account; unsupported routing is a blocker, with platform reverse proxy as a candidate fallback.

### Public contract and data

Search accepts bounded `q`, place, archive, century, sort, cursor and limit and returns `{items,nextCursor,total}` plus an opaque ID, approved fields and media availability. Facets derive from published rows only. Follow Wills' 24 default / 48 maximum page size, 120-character query cap, stable keyset pagination, invalid-input 400, rate-limit 429 and service 503 unless benchmark evidence supports a deliberate deviation. Use a Map-specific projection with nullable date/rights/source fields. Preserve source identity and a separate private asset map. Unknown dates do not enter numbered century facets. Index title, places, archive/reference and date based on query plans. Prototype rows are visual fixtures only.

### Preview and protected image policy

Use public low-resolution previews for catalogue cards, with metadata-only fallback when a preview is missing. Treat previews as deliberately published derivatives with no original URL. Originals and tile pyramids stay in private `essex-archives/maps/`, never `essex-media/media/astro-public/maps/`. Platform endpoint contracts should include map descriptor/tiles and original download, 401/403/404/503 behavior, no-store for protected responses, `nosniff`, safe filename and a member check on every request. OpenSeadragon loads a protected tile source lazily on View; it must surface mid-session denial and avoid caching protected tiles across users. Download always goes through a protected attachment response. Verify preview dimensions and URL leakage in tests.

### Mockup adaptation and interaction

Port layout and controls to Astro HTML/CSS and small TypeScript modules, following the Wills approach. Lazy-load OpenSeadragon on View. Preserve cards/list, filters, suggestion chips, details, previous/next map, zoom, pan, rotate and adjustment controls where compatible with tiled rendering. CSS filters apply to the tile canvas/container; do not claim they alter downloaded originals. Use shareable `/maps?map=<id>` state, safe same-origin sign-in return, browser Back, keyboard focus and reduced motion. Avoid React/Tailwind solely to reproduce the prototype.

### Parallel work boundaries

An integrator freezes contracts/fixtures first. Public UI, search/DB and viewer can then work concurrently in disjoint file trees; platform auth/media is an external dependency with a separate owner. The integrator runs cross-lane tests and preview checks after the lanes land. Each lane has small, independently verifiable tasks in `tasks.md`.

## Risks / Trade-offs

- [Platform endpoint or same-host routing unavailable] -> Hold release; verify in platform preview and actual Cloudflare plan before cutover.
- [Public preview leaks original resolution] -> Generate bounded derivatives and test anonymous access to all media paths.
- [Large map tiles or many tile checks increase cost] -> Benchmark tile size, cache policy and auth latency against representative scans.
- [Metadata from prototype is unverified] -> Publish only verified or explicitly estimated imported records.
- [High/Critical delivery gates fail closed] -> Resolve owning CI blockers; do not bypass quality checks.

## Migration Plan

1. Align public/private API contracts with Wills and the platform owner; validate Cloudflare route and plan support.
2. Test expand-only Map schema and least-privilege projection on a dev database; import unpublished samples, verify privacy, then publish a revision.
3. Integrate UI, search and viewer against contract fixtures, then test same-host platform preview with anonymous and member accounts.
4. Classify actual diff and run required local/CI gates. Merge only the checked commit under repository policy; verify production search and both denied/authorized media paths. Rollback only under guarded procedure, leaving DB/content recovery separate.
