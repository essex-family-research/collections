# Proposal

## Why

Researchers need a fast, public catalogue of Wills with member-only access to the original PDFs. The supplied mockup establishes the desired interface but currently searches 14 hard-coded records and generates demonstration PDFs, so it cannot serve the real archive.

## What Changes

- Add an Astro Wills catalogue matching the supplied `docs/Wills+Cards+Redesign.tar.gz` mockup: responsive cards/list, name and archival metadata, search, filters, sorting, and details.
- Serve the catalogue shell as static content and query public Wills metadata dynamically from a paginated search API backed by Neon PostgreSQL.
- Rank search results with exact and prefix matches on names and references before broader text and typo matches; measure relevance and latency against representative queries.
- Integrate PDF.js with a separately owned, member-gated PDF endpoint for originals in private R2 bucket `essex-archives/wills/`. The collections UI handles sign-in redirect, return state, and PDF error states; the platform owns session verification and R2 bytes.
- Publish Wills under the same browser hostname as platform sign-in, subject to a separately approved platform routing contract and delivery readiness.

## Capabilities

### New Capabilities

- `wills-catalogue`: Public discovery, search relevance, filters, and Wills metadata presentation.
- `wills-access-ui`: Member-gated PDF entry, viewing, downloading, and sign-in return behavior in the collections client.

### Modified Capabilities

None in this repository. Session verification, protected PDF transport, and R2 routing require a separately tracked platform change; this change does not claim their implementation or completion.

## Impact

- Expected risk: Critical if the eventual diff changes authorization logic or Cloudflare routing/configuration; the actual diff classifier sets the floor at implementation time.
- Security boundary: public catalogue metadata only; PDF bytes and R2 object keys remain private in the platform-owned service. The collections client must never treat its own sign-in state as authorization.
- Likely affected areas in collections: `src/pages`, UI modules/styles, public search API, Neon catalogue read model, and tests. `pdfjs-dist@6.5.438` is installed but unused. Platform session/R2/routing implementation is an external dependency, not a collections task.
- Delivery blockers already documented in `docs/ci/overview.md`: High/Critical independent QA currently fails closed; `main` lacks enforced protection, Auto-Merge is disabled, and Cloudflare credentials/Worker domain/Workers Builds are unverified. These must be resolved through the owning delivery-policy work before a production PR can pass and deploy.
- Out of scope: changing Better Auth internals, rebuilding sign-in/sign-up, making PDFs public, OCR/full-PDF content search, editing sibling repositories from this workspace, bulk ingest of unpublished archive material, and production credential or permission changes without owner approval.
