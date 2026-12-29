# Tasks

## External prerequisites (blockers, not collections task progress)

- Before the first High/Critical feature PR can merge, the delivery-policy owner must supply trusted independent-QA evidence, configure server-enforced protected `main` and required `quality-gate`, and verify `scripts/ci/merge-pr.mjs` allows only the checked commit. Current failures are documented in `docs/ci/overview.md` and `docs/ci/github-settings.md`; do not weaken the gates.
- Before production routing, the Cloudflare owner must verify scoped credentials, Worker/domain identity, Workers Builds, Service Binding or reverse-proxy capability, version history, billing, and rollback readiness. Record results; unverified plan capability remains a blocker.
- The platform owner must create and deliver a separate OpenSpec change for `/api/wills/:id/pdf`, role checks, private R2 access, and same-origin routing, with an exact contract and preview tests. Its tasks, PR, and release evidence belong to that repo.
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

## 3. Public search API (lane B; starts after 1.2 and 1.3)

- [ ] 3.1 Add expand-only dev schema for public catalogue projection and private document mapping with least-privilege read grants; verify migration and rollback on a dev database and prove collections role cannot SELECT private keys.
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

## 5. Collections integration (integrator; after lanes A-C and platform preview)

- [ ] 5.1 Connect page to live search/facets and viewer to platform preview PDF endpoint; verify same-origin e2e for anonymous search, member View/Download, expired session, and unavailable backend.
- [ ] 5.2 Confirm platform companion contract URL/commit for private `essex-archives/wills/`, anonymous-denial proof, role ordering, range/HEAD/416 behavior, and legacy public-media remediation evidence; verify all evidence exists before claiming end-to-end readiness.
- [ ] 5.3 Classify each actual diff with `node scripts/ci/classify-risk.mjs --base origin/main --head HEAD`, record progress with `scripts/ci/task-ledger.mjs`, and execute every required local gate; verify successful logs and mark unavailable gates blocked.
- [ ] 5.4 Run `openspec validate --all --strict` and required security, independent QA, integration, accessibility, visual, bundle, and e2e checks; verify results for the exact PR head before `scripts/ci/merge-pr.mjs` is considered.
- [ ] 5.5 After separately authorized production routing, run `scripts/ci/verify-production.mjs` and live public-search/authorized/anonymous PDF probes; verify deployment commit matches the checked commit and `scripts/ci/rollback.mjs --readiness` evidence is recorded.
