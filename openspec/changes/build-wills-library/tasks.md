# Tasks

## External prerequisites (blockers, not collections task progress)

- Before the first High/Critical feature PR can merge, the delivery-policy owner must supply trusted independent-QA evidence, configure server-enforced protected `main` and required `quality-gate`, and verify `scripts/ci/merge-pr.mjs` allows only the checked commit. Current failures are documented in `docs/ci/overview.md` and `docs/ci/github-settings.md`; do not weaken the gates.
- Before production routing, the Cloudflare owner must verify scoped credentials, Worker/domain identity, Workers Builds, Service Binding or reverse-proxy capability, version history, billing, and rollback readiness. Record results; unverified plan capability remains a blocker.
- The platform owner must create and deliver a separate OpenSpec change implementing identity signing per `docs/wills-identity-contract.md` (`x-essex-identity`/`x-essex-signature`, HMAC-SHA256 over `v1.` + header, audience `collections-wills`, <=60 s lifetime, single-use nonce) and same-origin header injection for `/wills` and `/api/wills/*`. Collections verifies fail-closed and owns the PDF endpoint in this pilot; the signing work, its tasks, PR, and release evidence belong to the platform repo. Verify with a real member session and a direct-host anonymous 401 probe.
- The media owner must prove originals in private `essex-archives/wills/` and legacy PDFs in `essex-media/media/astro-public/wills/` cannot be read anonymously; remediate any legacy exposure and repeat the proof before release.

## 1. Freeze contracts and fixtures (integrator; before parallel lanes)

- [ ] 1.1 Record approved metadata fields, nullable rules, source identifiers, publication state, and sample PDF availability in a sanitized fixture; verify sample rows against the approved manifest and exclude private keys.
- [ ] 1.2 Publish typed public search/facets and external PDF client contracts matching `design.md`, including exact paths, published-only ID lookup, 24/48 limits, 120-character q, sort defaults, cursor rules, 400/429/503 errors, cache headers, and sign-in return; verify contract fixtures and schema tests.
- [x] 1.3 Establish 50 golden queries and a representative 10k-row synthetic/dev dataset with top-result expectations (one-edit typo top five, exact match first); verify the fixture generator is deterministic and records its seed.
- [x] 1.4 Assign non-overlapping worktrees/file ownership: A page/styles, B API/search/DB, C viewer, integrator shared config/specs; verify each lane's file list and handoff contract are documented before parallel edits.

## 2. Public page (lane A; starts after 1.2)

- [x] 2.1 Build prerendered `/wills` Astro shell and mockup-aligned cards/list/detail with local SVG and system fonts; verify mobile and desktop Playwright screenshots plus no private fields in generated HTML.
- [x] 2.2 Add suggestion chips, copy-reference, filters, sort, and visible pagination against contract fixtures; verify Playwright interactions and accessible copied confirmation.
- [x] 2.3 Make query/filter/sort and `will` detail shareable in `/wills` URL with Back/Escape behavior; verify deep-link and history tests, including malformed parameters and IDs outside the current page.
- [x] 2.4 Add loading/empty/429/503 states, keyboard focus, aria-live results, and reduced motion; verify targeted accessibility and UI tests and document visual deviations from mockup.

## 3. Member-gated search API (lane B; starts after 1.2 and 1.3)

- [ ] 3.1 Add expand-only dev schema for the catalogue projection (`migrations/wills/001_expand.sql`) and the private `collections.wills_documents` mapping plus `collections.wills_audit` (`002_collections_schema.sql`, NOLOGIN roles, no DELETE grants, REVOKE FROM PUBLIC); verify migration and rollback on a dev database and prove the collections read role cannot SELECT private keys.
- [ ] 3.2 Implement approved-manifest validation and stable UUID/source-ID matching; verify duplicate rejection and idempotent second import on a dev database.
- [ ] 3.3 Implement publication projection, nullable year/century handling, and facets from published rows only; verify integration tests exclude drafts from items, totals, and facet counts.
- [ ] 3.4 Implement tiered ranking and indexed candidate retrieval; verify all 50 golden queries and EXPLAIN evidence, including one-edit typo top five and exact reference first.
- [ ] 3.5 Implement bounded API validation, keyset cursor/revision, rate limits, public-only response, and 400/429/503 errors; verify contract tests, cursor mutation tests, and absence of key/PII leakage.
- [ ] 3.6 Benchmark 10k rows/50 queries and document environment, p50/p95, EXPLAIN, cost controls, and >= required relevance; verify p95 <= 800 ms and zero golden failures or record a blocker.
- [ ] 3.7 Document and test the handoff to `automate-maps-wills-ingestion`: approved-manifest import is the initial/manual path, and one automated publisher owns later writes to `wills_catalogue`; verify concurrent/versioned writes cannot silently overwrite a published row.

## 4. PDF access client (lane C; starts after 1.2)

- [ ] 4.1 Add lazy PDF.js viewer and worker asset with same-origin PDF request; verify PDF.js stays out of catalogue-only visits and CSP works in preview.
- [ ] 4.2 Add View/Download entry, disabled state for `hasPdf=false`, and safe `/wills` sign-in return retaining query/filter/sort/Will/action; verify tests reject external return URLs.
- [x] 4.3 Handle 401/403/404/503 and session expiry on later range requests with distinct retry/sign-in UI; verify mocked endpoint tests and no private URL/key rendering.
- [x] 4.4 Complete viewer keyboard/focus/reduced-motion behavior and document PDF.js worker/CSP configuration; verify Playwright a11y and focus restoration tests.

## 6. Pilot wiring: member-only metadata, HMAC identity, collections-owned PDF (flag OFF)

- [x] 6.1 Implement fail-closed HMAC-SHA256 identity verification (`src/lib/wills/server/identity.ts`: audience, <=60 s lifetime, 5 s future skew, roles, nonce bounds, timing-safe compare, bounded replay cache, `requireMember` 401); verify with `tests/unit/wills-identity.test.mjs` covering valid acceptance plus missing secret/header, tampered signature, bad claims, expired/future tokens, and nonce replay rejection.
- [x] 6.2 Replace `WILLS_PUBLIC_CATALOGUE_ENABLED` with `WILLS_CATALOGUE_ENABLED` (only the exact string `true` enables; default false) and require a verified member identity on search/facets before any DB lookup, with `Cache-Control: private, no-store` success bodies and rate limiting retained; verify via `tests/unit/wills-api-http.test.mjs` (flag semantics, private no-store bodies), `tests/unit/wills-identity.test.mjs` (`requireMember` 401 fail-closed), and the preview integration test asserting flag-off 503 first.
- [x] 6.3 Implement the collections-owned document endpoint (`src/lib/wills/server/document.ts` + thin `src/pages/api/wills/[id]/pdf.ts`, GET+HEAD) with the fixed order flag 503 -> identity 401 (before any lookup) -> rate limit 429 -> UUID 400 -> missing DB/ARCHIVES 503 -> published lookup 404, Range 206/suffix, 416 with `Content-Range: bytes */size`, 304, HEAD without body, inline/attachment disposition, `private, no-store`, nosniff, and a keyless audit line; verify with `tests/unit/wills-document.test.mjs` using fake db/R2 (fake db throws if invoked on 401).
- [ ] 6.4 Add `migrations/wills/002_collections_schema.sql` (collections schema, documents/audit tables, NOLOGIN roles, least-privilege grants, no DELETE, REVOKE FROM PUBLIC, dev-first production gate); verify by applying it on a disposable dev branch and asserting role privileges — blocked until a disposable PostgreSQL/Neon branch is available, never Production.
- [x] 6.5 Bind the private archives bucket and the fail-closed flag in `cloudflare.config.ts` (`ARCHIVES` R2 binding, `WILLS_CATALOGUE_ENABLED` text var `false`); verify with `npm run typecheck`, `npm run build`, and `npm run bundle:validate`.
- [x] 6.6 Add `scripts/wills/import-pilot.mjs` (dry-run default validating 15 rows/41 documents, sha256 format, `wills/` key prefix, DOCX held list; `--apply-dev` guarded by `WILLS_DEV_DATABASE_URL` + non-production `WILLS_DEV_BRANCH_ID`, idempotent active-revision no-op, no deletes); verify with `tests/unit/wills-import-pilot.test.mjs` for the dry-run validation and rejection paths.
- [x] 6.7 Publish the platform companion contract `docs/wills-identity-contract.md` (same-origin routing, signing rules, secrets list, production gates owned by Michael); verify `npm run openspec:validate` passes with the updated proposal/design/tasks/specs.

## 5. Collections integration (integrator; after lanes A-C and platform preview)

- [ ] 5.1 Connect page to live member-gated search/facets and viewer to the collections-owned `GET/HEAD /api/wills/:id/pdf` endpoint; verify same-origin e2e for guest 401 on metadata and PDF, member search/View/Download with a valid signed identity, expired identity, and unavailable backend.
- [ ] 5.2 Confirm the platform companion signing change URL/commit against `docs/wills-identity-contract.md`, private `essex-archives/wills/` anonymous-denial proof, role ordering, range/HEAD/416 behavior, and legacy public-media remediation evidence; verify all evidence exists before claiming end-to-end readiness.
- [ ] 5.3 Classify each actual diff with `node scripts/ci/classify-risk.mjs --base origin/main --head HEAD`, record progress with `scripts/ci/task-ledger.mjs`, and execute every required local gate; verify successful logs and mark unavailable gates blocked.
- [ ] 5.4 Run `openspec validate --all --strict` and required security, independent QA, integration, accessibility, visual, bundle, and e2e checks; verify results for the exact PR head before `scripts/ci/merge-pr.mjs` is considered.
- [ ] 5.5 After separately authorized production routing, run `scripts/ci/verify-production.mjs` and live public-search/authorized/anonymous PDF probes; verify deployment commit matches the checked commit and `scripts/ci/rollback.mjs --readiness` evidence is recorded.

## 7. QA fixes: DB nonce claim, views, importer guard, split credentials (Critical, flag OFF)

- [x] 7.1 Replace the per-isolate nonce Map with a Neon claim: migration `003` adds `collections.claim_nonce` (SECURITY DEFINER, locked search_path, hashed nonces, reader+media EXECUTE, no table access); identity verification claims after signature/rate-limit/validation and fails closed 503 when the claim cannot run; verify with `tests/unit/wills-identity.test.mjs` (cross-isolate replay, guest never reaches claim, claim-down 503) and `tests/unit/wills-document.test.mjs` (replay 401, lookup once).
- [x] 7.2 Migration `003` reader member views (published only, no `source_*`, active/previous revisions) and media lookup view (published JOIN as view owner); repository reads member views, document endpoint reads media view; verify with `tests/unit/wills-api-repository.test.mjs`, `tests/unit/wills-document.test.mjs`, `tests/unit/wills-migrations.test.mjs`.
- [x] 7.3 Migration `004` revokes legacy reader/media direct-table grants (incl. legacy `collections_wills_reader` when present), keeping view + claim + audit paths; rollout order 003 -> deploy -> 004 documented in migration headers and `docs/wills-identity-contract.md`.
- [x] 7.4 Importer production guard: `scripts/wills/dev-guard.mjs` binds `--confirm-dev-branch=<branch-id>` + dev sentinel row (`collections.wills_environment`, owner-seeded on dev only, no row inserted by migration) + endpoint host + branch id + login role + non-superuser; applied to import, import-pilot, and publish; verify with `tests/unit/wills-dev-guard.test.mjs` and `tests/unit/wills-import-pilot.test.mjs`.
- [x] 7.5 Split `WILLS_READER_DATABASE_URL` / `WILLS_MEDIA_DATABASE_URL`, retire the single `WILLS_DATABASE_URL`, keep `WILLS_CATALOGUE_ENABLED=false`; verify flag-off 503 unchanged in existing suites.
- [ ] 7.6 Apply 001-004 on a disposable Neon dev branch, seed the dev sentinel, and verify the grant matrix, draft/`source_*` denial, media-view lookup, and nonce replay with real roles (`tests/integration/wills-database.test.mjs`); blocked until dev branch credentials are provided, never Production. Production migration and flag-on remain separate owner approvals.
