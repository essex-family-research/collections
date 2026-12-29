# Spec Delta

## Purpose

Lets visitors discover published historic maps through searchable public metadata and responsive catalogue views without requiring an account.

## ADDED Requirements

### Requirement: Public published catalogue
The system SHALL let anonymous visitors search and read approved metadata for published maps without exposing original image bytes, private storage keys or unpublished records.

#### Scenario: Guest searches
- **WHEN** a guest searches by place or title
- **THEN** matching published map metadata appears without a sign-in prompt

#### Scenario: Unpublished map
- **WHEN** a map is draft or awaiting review
- **THEN** it does not appear in results, totals, facets or public detail

### Requirement: Map discovery controls
The catalogue SHALL provide query, place, archive, century, sorting, grid/list layout and shareable detail state with accessible feedback.

#### Scenario: Filter and layout
- **WHEN** a visitor applies a place filter and switches to list layout
- **THEN** results reflect both choices while preserving the query

#### Scenario: Empty results
- **WHEN** no published maps match
- **THEN** an empty state offers a way to clear search and filters

#### Scenario: Detail link
- **WHEN** a visitor opens a map detail link and then uses browser Back
- **THEN** the detail opens directly and Back restores the preceding catalogue state

### Requirement: Bounded catalogue queries
The system SHALL return stable, bounded pages of published results and reject invalid or excessive public inputs without unbounded work.

#### Scenario: Large result set
- **WHEN** a query matches more than one page
- **THEN** the response includes a bounded page and a means to fetch the next page

#### Scenario: Invalid query
- **WHEN** a client supplies an invalid filter, sort, cursor or excessive query length
- **THEN** the service returns a documented client error

### Requirement: Honest archival metadata
The catalogue SHALL distinguish verified, estimated and unknown values and SHALL not present prototype data as verified archive facts.

#### Scenario: Estimated date
- **WHEN** a published map has a date inferred without a confirming source
- **THEN** the detail labels the date as estimated
