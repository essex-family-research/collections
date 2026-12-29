# Spec Delta

## Purpose

Lets visitors discover digitized Wills through a public, responsive catalogue with predictable search relevance and archival metadata.

## ADDED Requirements

### Requirement: Public catalogue access

The system SHALL let visitors browse Wills metadata and search without signing in; public responses MUST exclude PDF bytes, private storage keys, and member data.

#### Scenario: Anonymous visitor searches

- **WHEN** an unsigned visitor opens the Wills page and submits a query
- **THEN** matching public metadata is displayed without a sign-in prompt

#### Scenario: Release prerequisites are not verified

- **WHEN** the public Wills API is deployed before distributed edge rate limiting and catalogue privacy checks are approved
- **THEN** the search and facets endpoints return an uncached unavailable response without querying the database, even if a database URL is present

#### Scenario: Public response excludes private fields

- **WHEN** a client requests a catalogue result
- **THEN** the response contains only approved public metadata and an opaque Will identifier

#### Scenario: Unpublished record

- **WHEN** a Will is unpublished
- **THEN** it appears in neither results, totals, nor facet counts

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
