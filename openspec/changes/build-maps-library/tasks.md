# Tasks

Execution rule: integrator completes group 1, then lanes A/B/C work concurrently only in their assigned paths. The platform owner delivers private media/routing in a separate repository; Collections agents do not edit it. Integrator owns cross-lane files, integration and release. Do not start Maps implementation while the existing Wills lanes claim shared files.

## External prerequisites (blockers, not Collections task progress)

- Platform must serve member-checked originals/tiles from private `essex-archives/maps/`; direct anonymous R2 access and the old `essex-media/media/astro-public/maps/` path must not expose originals.
- Critical delivery-policy owner authorization, protected `main`, Cloudflare routing and Workers Builds checks in `docs/ci/overview.md` must be resolved before merge/deployment. Independent QA is not a gate.

## 1. Integrator: freeze boundaries and fixtures

- [ ] 1.1 Define Map public types, endpoint paths, URL state and sign-in return in `src/lib/maps/contracts.ts`; verify unit tests cover invalid return targets and response shapes.
- [ ] 1.2 Create sanitized Map search/facet/media response fixtures in `tests/fixtures/maps/**`, distinguishing published, draft, missing preview and nullable dates; verify fixture-schema tests pass.
- [ ] 1.3 Record exact route ownership and platform member/tile/download contract in `docs/maps/contracts.md`; verify platform owner acknowledges the contract and preview endpoint tests deny anonymous bytes. This is an external release dependency, not platform implementation in this repo.
- [ ] 1.4 Record lane paths and handoff rules in `docs/maps/lanes.md`; verify no two concurrent lanes own the same writable path.
- [ ] 1.5 Record Maps catalogue writer handoff with `automate-maps-wills-ingestion` in `docs/maps/contracts.md`; verify the initial Map loader and later Muse.AI publisher cannot write the same row concurrently without a versioned contract.

## 2. Lane A: public Maps page (after 1.1-1.2)

Ownership: `src/pages/maps.astro`, `src/styles/maps.css`, `src/scripts/maps/catalogue/**`, `tests/unit/maps-page-*.test.mjs`, `tests/e2e/maps-catalogue.spec.ts`.

- [ ] 2.1 Port mockup shell, header, responsive cards/list and visible metadata to `/maps`; verify fixture-based page test and mobile/desktop Playwright snapshots.
- [ ] 2.2 Connect query, suggestion chips, place/archive/century filters, sort and paged results to frozen API contract; verify interaction tests preserve query across controls.
- [ ] 2.3 Add shareable detail, browser Back, loading/empty/error feedback and accessible announcements; verify keyboard and deep-link Playwright cases.
- [ ] 2.4 Add public bounded preview and metadata-only fallback without original URLs; verify anonymous page/network test finds no protected bytes or storage key.

## 3. Lane B: catalogue API and Neon (after 1.1-1.2)

Ownership: `src/pages/api/maps/**`, `src/lib/maps/server/**`, `migrations/maps/**`, `tests/unit/maps-api-*.test.mjs`, `tests/integration/maps-*.test.mjs`.

- [ ] 3.1 Add expand-only Map catalogue projection and least-privilege read grants in dev migration; verify integration test excludes private asset mapping from read role.
- [ ] 3.2 Implement bounded published-only search with validated filters/sort, stable cursor and documented 400/429/503 responses; verify unit and dev-DB integration tests, including draft exclusion.
- [ ] 3.3 Implement published-only facets and nullable date/century rules; verify fixture and DB integration tests.
- [ ] 3.4 Add query indexes and representative ranking/latency benchmark with documented method; verify expected fixtures and record EXPLAIN/latency evidence.

## 4. Lane C: member viewer (after 1.1-1.3)

Ownership: `src/scripts/maps/viewer/**`, `tests/unit/maps-viewer-*.test.mjs`, `tests/e2e/maps-viewer.spec.ts`.

- [ ] 4.1 Lazy-load OpenSeadragon 6.1.1 and protected tile descriptor only on View; verify catalogue-only visit excludes viewer bundle and guest direct requests are denied in preview.
- [ ] 4.2 Add zoom, pan, rotation, reset, previous/next, map details and compatible colour controls; verify keyboard and pointer tests on representative large maps.
- [ ] 4.3 Add safe sign-in return, protected download and 401/403/404/503/expired-session feedback; verify mocked contract tests and same-host preview tests.
- [ ] 4.4 Complete dialog focus handling, reduced-motion support and accessible labels; verify keyboard e2e and accessibility assertions.

## 5. Integrator: cross-lane delivery

- [ ] 5.1 Connect page, API and viewer to platform preview only after private `essex-archives/maps/` access is proven; verify anonymous search, member view/download and denied direct tile and old-public-path e2e.
- [ ] 5.2 Verify actual Cloudflare routing, upload/media plan limits and private preview behavior; record unsupported capability as blocker in `docs/maps/contracts.md` and verify no release claim if blocked.
- [ ] 5.3 Classify actual diff and run required local gates (`typecheck`, unit, strict OpenSpec, build, bundle, targeted e2e and DB integration where required); record only gates that actually pass in task ledger.
- [ ] 5.4 Deliver through one Maps PR under repository merge guards and verify production public search plus anonymous denial/member access after deployment; record deployment evidence before marking complete.
