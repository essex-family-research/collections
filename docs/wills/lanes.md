# Wills lanes — file ownership & handoff contracts

Task 1.4 of `openspec/changes/build-wills-library/tasks.md`. All lanes share one
working tree (`collections/`); parallelism is safe because write scopes are
disjoint. Do not edit files outside your scope — route changes through the
integrator.

## Ownership

| Lane | Owner | Files (write) | Starts after |
|------|-------|---------------|--------------|
| Integrator | lead | `src/lib/wills/contracts.ts`, `scripts/fixtures/**`, `tests/fixtures/wills/**`, `tests/unit/wills-contracts.test.mjs`, `tests/unit/wills-fixture-generator.test.mjs`, `docs/wills/**`, `openspec/**`, `scripts/ci/**`, `package.json`, configs | — |
| A — public page | agent | `src/pages/wills.astro` (and `src/pages/wills/**` if needed), `src/styles/wills.css`, `src/scripts/wills/**`, `tests/e2e/wills-catalogue.spec.ts`, `tests/unit/wills-page-*.test.mjs` | 1.2 ✓ |
| B — API/search/DB | agent | `src/pages/api/wills/search.ts`, `src/pages/api/wills/facets.ts`, `src/lib/wills/server/**`, `migrations/wills/**`, `scripts/wills/import.mjs`, `scripts/wills/benchmark.mjs`, `tests/integration/wills-*.test.mjs`, `tests/unit/wills-api-*.test.mjs` | 1.2 + 1.3 ✓ |
| C — PDF viewer | agent | `src/scripts/viewer/**`, `tests/e2e/wills-viewer.spec.ts`, `tests/unit/wills-viewer-*.test.mjs` | 1.2 ✓ |

## Handoff contracts (frozen — integrator changes only)

- **Types & constants**: `src/lib/wills/contracts.ts` — routes, limits (24/48/120),
  sorts, `PublicWill`, `SearchResponse`, `FacetsResponse`, error envelope,
  `safeReturnPath`/`signInUrl`, `pdfEndpointUrl`, `centuryOf`, `VIEWER_ATTR`.
- **DOM bridge A→C**: lane A renders View/Download controls with
  `data-wills-action`, `data-will-id`, `data-has-pdf` (see `VIEWER_ATTR`);
  lane C binds delegated listeners via `initWillViewer(root?)` exported from
  `src/scripts/viewer/index.ts` (stub exists; C replaces the body, signature frozen).
  `initWillViewer` must be idempotent.
- **Fixtures**: lane A builds/tests against `tests/fixtures/wills/contracts/*.json`;
  lane B implements responses matching those fixtures; lane B verifies ranking
  with `tests/fixtures/wills/golden-queries.json` + generator
  (`scripts/fixtures/generate-wills-dataset.mjs`, seed `wills-10k-v1`).
- **Sample public rows**: `tests/fixtures/wills/public-sample.json` (manifest
  inside) — B's projection/importer must satisfy it; A may render it.

## Rules for all lanes

- Never commit; never push; never touch `.github/`, `scripts/ci/`, `openspec/`, `package.json`.
- No new runtime dependencies (no React/Tailwind/lucide; local SVG + system fonts only).
- Parallel-safe validation only: `npm run typecheck`, `npm run test:unit`,
  and your own targeted `node --test tests/unit/<yours>`.
- Forbidden during parallel lanes (integrator runs them at integration):
  `npm run build`, `astro dev`, `npm run test:e2e`, `npm run test:integration`,
  `openspec:validate`, `bundle:validate`.
- No DB is available in this environment (no disposable PostgreSQL/Neon branch): lane B
  ships migration SQL + code; DB-backed tests must skip with an explicit
  `blocked` message when `WILLS_DEV_DATABASE_URL` and `WILLS_DEV_BRANCH_ID` are absent — never fake a pass.
- Platform `/api/wills/:id/pdf` does not exist yet (external change): lane C
  tests against mocked responses only.
