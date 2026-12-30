# Spec Delta

## Purpose

Lets visitors discover digitized Wills through a public, responsive catalogue with predictable search relevance and archival metadata.

## ADDED Requirements

### Requirement: Member-gated catalogue access

The system SHALL serve Wills metadata only to requests carrying a verified platform-signed member identity, behind the fail-closed `WILLS_CATALOGUE_ENABLED` flag; metadata responses MUST exclude PDF bytes, private storage keys, and member data and MUST never be shared-cached.

#### Scenario: Guest requests metadata

- **WHEN** an unsigned visitor (or a direct host request without valid signed identity headers) calls the search or facets endpoint
- **THEN** the endpoint returns an uncached 401 without querying the database, even when the catalogue flag is on

#### Scenario: Flag is off

- **WHEN** `WILLS_CATALOGUE_ENABLED` is unset, empty, or anything other than the exact string `true`
- **THEN** the search and facets endpoints return an uncached 503 before identity verification, rate-limit accounting, or any database lookup

#### Scenario: Verified member searches

- **WHEN** a request carries a valid `x-essex-identity`/`x-essex-signature` pair for audience `collections-wills` while the flag is on
- **THEN** matching metadata is returned with `Cache-Control: private, no-store`, still rate limited and bounded as specified

#### Scenario: Release prerequisites are not verified

- **WHEN** the Wills API is deployed before distributed edge rate limiting and catalogue privacy checks are approved
- **THEN** the search and facets endpoints keep failing closed with an uncached unavailable response without querying the database, even if a database URL is present

#### Scenario: Metadata response excludes private fields

- **WHEN** an authorized client requests a catalogue result
- **THEN** the response contains only approved public metadata and an opaque Will identifier, never an R2 key or another member's data

#### Scenario: Unpublished record

- **WHEN** a Will is unpublished
- **THEN** it appears in neither results, totals, nor facet counts

### Requirement: Signed identity verification

The system SHALL verify `x-essex-identity`/`x-essex-signature` headers with HMAC-SHA256 over `"v1." + <identity header value>` keyed by `COLLECTIONS_IDENTITY_HMAC_SECRET`, and SHALL fail closed to "no identity" for any missing, malformed, or unverifiable input.

#### Scenario: Claim validation

- **WHEN** a signed identity is presented
- **THEN** it is accepted only when the audience is `collections-wills`, the lifetime `exp - iat` is at most 60 seconds, `iat` is no more than 5 seconds in the future, the token is unexpired, the role is `member` or `owner`, and the nonce is 16-128 characters
#### Scenario: Tampered identity header

- **WHEN** any byte of the identity header or its signature is altered
- **THEN** verification fails closed and the request is treated as a guest

#### Scenario: Replayed nonce

- **WHEN** a previously verified nonce is presented again within its validity window, including against a different Worker isolate
- **THEN** the identity is rejected by the database nonce claim (`collections.claim_nonce`, SECURITY DEFINER) before any member data is served, with no per-isolate fallback

#### Scenario: Nonce claim unavailable

- **WHEN** the nonce claim cannot run because the split reader/media database URL is unset or Neon is unreachable
- **THEN** the request fails closed with an uncached 503 and no member data is served

#### Scenario: Missing secret

- **WHEN** `COLLECTIONS_IDENTITY_HMAC_SECRET` is unset or empty
- **THEN** verification fails closed; no request is ever authorized by an unsigned header

### Requirement: Database-layer least privilege

The system SHALL enforce catalogue/document access at the database layer through views with split reader/media credentials; neither role SHALL hold direct catalogue, revisions, or documents table access after the contract migration.

#### Scenario: Reader cannot see drafts or provenance

- **WHEN** the reader role queries the database directly
- **THEN** draft rows and `source_*` columns are absent (published-only member views via `WILLS_READER_DATABASE_URL`, plus nonce-claim EXECUTE) and direct table SELECT is denied

#### Scenario: Media lookup without catalogue grant

- **WHEN** the media endpoint resolves a published document
- **THEN** the lookup succeeds through the media view (via `WILLS_MEDIA_DATABASE_URL`, plus audit insert and nonce-claim EXECUTE) while direct catalogue/documents table SELECT for the media role is denied

#### Scenario: Importer production guard

- **WHEN** a dev write script runs without `--confirm-dev-branch=<branch-id>`, or the target database has no dev sentinel row, or endpoint/branch/role do not match the sentinel
- **THEN** the script refuses before any write

### Requirement: Mockup-aligned discovery interface

The system SHALL present responsive card and list views, a shareable detail state, suggestion chips, copy-reference control, and controls for query, parish, archive, century, and sort order based on the supplied mockup.

#### Scenario: Visitor changes layout and filters

- **WHEN** a visitor switches layout or applies a filter
- **THEN** the visible results reflect the selected layout and filter without losing the current query

#### Scenario: No matches

- **WHEN** no Wills match the current search and filters
- **THEN** the page displays an empty state and a way to clear the search or filters

#### Scenario: Detail deep link

- **WHEN** a visitor opens a link to a Will detail and then uses browser Back
- **THEN** the detail opens directly and Back restores the prior catalogue state

#### Scenario: Detail outside the current result page

- **WHEN** a visitor opens a direct link to a published Will absent from the current result page
- **THEN** the page resolves that Will by its opaque ID without exposing unpublished records

#### Scenario: Copy reference

- **WHEN** a visitor selects Copy reference
- **THEN** the archival reference is copied and an accessible confirmation appears

### Requirement: Ranked and bounded search

The system SHALL default to relevance order for nonempty queries, rank exact reference and person-name matches ahead of broader field matches, support typo-tolerant matching for queries of at least four characters, and return results in bounded pages with stable tie-breaking.

#### Scenario: Exact match outranks broad match

- **WHEN** a query exactly matches one Will's archive reference or person name and partially matches another Will's metadata
- **THEN** the exact match appears first under relevance sorting

#### Scenario: Misspelled query

- **WHEN** a query of at least four characters has one character inserted, removed, or substituted in an indexed name or place
- **THEN** golden-query fixtures include the intended Will in the first five results after stronger exact and prefix matches

#### Scenario: Large result set

- **WHEN** a query matches more records than one page
- **THEN** the response returns a bounded page and a means to request the next page with stable ordering

#### Scenario: Invalid public search input

- **WHEN** a client sends an invalid cursor, filter, sort, query length, or page limit
- **THEN** the service returns a documented client error without running an unbounded search

### Requirement: Accessible search feedback

The catalogue SHALL announce result changes and errors, support keyboard operation, and honor reduced-motion preferences.

#### Scenario: Search completes

- **WHEN** a keyboard or screen-reader user submits a search
- **THEN** the result count or error is announced without unexpected focus movement

### Requirement: Search feedback and resilience

The system SHALL distinguish loading, empty, and unavailable states and SHALL preserve user input when a search fails.

#### Scenario: Search service unavailable

- **WHEN** the search service fails
- **THEN** the page shows a retryable error without displaying fabricated results or clearing the query
