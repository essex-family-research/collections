# Wills integration status

Local verification on 2026-12-29: 292 unit tests passed; 13 Wills Playwright
tests passed against mocked search/PDF responses; typecheck, Astro build,
OpenSpec validation, and Cloudflare bundle dry-run passed. The general
integration suite passed four preview checks and explicitly skipped its one
Wills database check. These results do not establish production readiness.

## Evidence still needed

1. **Disposable PostgreSQL/Neon branch.** Set `WILLS_DEV_DATABASE_URL` and a
   non-production `WILLS_DEV_BRANCH_ID`, apply `migrations/wills/001`–`004`
   in order (003 views/claim_nonce/sentinel table, 004 legacy-grant revoke),
   seed the dev sentinel row (`collections.wills_environment`:
   environment `dev`, branch id, endpoint host, writer login role — dev
   branch only, never Production), import a controlled fixture with
   `--confirm-dev-branch=<branch-id>`, and verify published-only items,
   totals and facets, the reader/media grant matrix (member views vs media
   view, no draft/`source_*`/documents-table access), and cross-isolate
   nonce replay rejection. Run the 50 golden queries and 10k-row benchmark
   with EXPLAIN; record p50, p95, environment and query plans. A skipped DB
   test is a blocker, not a pass.
2. **Platform companion change.** Current platform main serves `/wall/login`
   and redirects successful login to `/wall/profile` or `/community`; it has no
   Wills `returnTo` flow. Collections' `/sign-in?returnTo=...` is provisional.
   Agree and implement an allowlisted return contract, protected PDF route,
   role checks, R2 access, range/HEAD behavior, and same-host routing in the
   owning platform repo. Verify with a real member and anonymous session.
3. **Cloudflare production setup.** The local bundle dry-run lists `SESSION`,
   `IMAGES`, and `ASSETS`; it does not establish the Wills Neon binding.
   `WILLS_CATALOGUE_ENABLED` was set to exactly `true` by Michael on
   2026-12-30 (dashboard + code agree; rollback = set `false` and
   redeploy). The endpoints stay member-only (valid platform-signed
   identity per `docs/wills-identity-contract.md`: guest `401` before any
   DB lookup) and both Wills public APIs still fail closed uncached `503`
   until the database URL secrets are placed and the target Neon branch is
   migrated. The owner must still verify scoped DB read access and
   private-key denial on dev, distributed public-search rate limits, domain
   routing, CSP, Workers Builds, and private media access on the target
   account before the production release. The isolate limiter
   alone is not sufficient for public traffic.
4. **Delivery gates.** The repository's High/Critical independent QA currently
   fails closed; protected `main`, Auto-Merge, and Cloudflare deployment setup
   remain unverified per `docs/ci/overview.md`. Keep release tasks open until
   the owning delivery-policy work provides evidence.

The supplied tarball and any other pre-existing untracked work remain outside
this integration result. No production credentials or deployment were used.
