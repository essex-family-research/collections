# Proposal

## Why

Researchers need a fast, public catalogue of Wills with member-only access to the original PDFs. The supplied mockup establishes the desired interface but currently searches 14 hard-coded records and generates demonstration PDFs, so it cannot serve the real archive.

## What Changes

- Add an Astro Wills catalogue matching the supplied `docs/Wills+Cards+Redesign.tar.gz` mockup: responsive cards/list, name and archival metadata, search, filters, sorting, and details.
- Serve the catalogue shell as static content and query Wills metadata dynamically from a paginated search API backed by Neon PostgreSQL. Metadata is member-only in the pilot: search and facets verify a platform-signed HMAC identity before any database lookup and stay behind `WILLS_CATALOGUE_ENABLED` (only the exact string `true` enables them; Michael enabled the flag 2026-12-30, dashboard + code agree).
- Rank search results with exact and prefix matches on names and references before broader text and typo matches; measure relevance and latency against representative queries.
- Serve originals through a collections-owned, member-gated `GET/HEAD /api/wills/{id}/pdf?download=0|1` endpoint reading private R2 bucket `essex-archives/wills/` via the Worker `ARCHIVES` binding (no presigned URLs, no browser-direct R2). The platform companion contract (`docs/wills-identity-contract.md`) has the platform sign `x-essex-identity`/`x-essex-signature` headers (HMAC-SHA256, audience `collections-wills`, ≤60 s lifetime, single-use nonce); collections verifies fail-closed and returns 401 for direct host access. DOCX originals import as `held` and are never served.
- Publish Wills under the same browser hostname as platform sign-in, subject to the platform identity-signing companion change and delivery readiness; the pilot originally shipped flag OFF (historical; enabled by Michael 2026-12-30).

## Capabilities

### New Capabilities

- `wills-catalogue`: Member-gated discovery, search relevance, filters, and Wills metadata presentation.
- `wills-access-ui`: Member-gated PDF entry, viewing, downloading, and sign-in return behavior in the collections client, against the collections-owned document endpoint.

### Modified Capabilities

None in this repository. Platform HMAC identity signing and same-host header injection require a separately tracked platform change against `docs/wills-identity-contract.md`; this change does not claim their implementation or completion.

## Impact

- Expected risk: Critical if the eventual diff changes authorization logic or Cloudflare routing/configuration; the actual diff classifier sets the floor at implementation time.
- Security boundary: member-only catalogue metadata behind a verified HMAC identity; PDF bytes and R2 object keys never appear in responses, logs, or URLs. The collections client must never treat its own sign-in state as authorization — only the signed identity header counts, and verification fails closed.
- Likely affected areas in collections: `src/pages`, UI modules/styles, member-gated search API, the collections-owned PDF endpoint and `ARCHIVES` binding, Neon catalogue read model (`migrations/wills/001_expand.sql`, `002_collections_schema.sql`), the pilot importer, and tests. Platform identity signing is an external dependency, not a collections task.
- Delivery blockers already documented in `docs/ci/overview.md`: High/Critical independent QA currently fails closed; `main` lacks enforced protection, Auto-Merge is disabled, and Cloudflare credentials/Worker domain/Workers Builds are unverified. These must be resolved through the owning delivery-policy work before a production PR can pass and deploy.
- Out of scope: changing Better Auth internals, rebuilding sign-in/sign-up, making PDFs public, OCR/full-PDF content search, editing sibling repositories from this workspace, bulk ingest of unpublished archive material, and production credential or permission changes without owner approval.
