# Spec Delta

## Purpose

Lets a trusted Muse.AI integration ingest Maps and Wills from the connected Google Drive, preserve research provenance and publish only records that meet explicit quality rules.

## ADDED Requirements

### Requirement: Trusted and idempotent submission
The system SHALL accept file and metadata submissions only from an authorized integration and SHALL match retries by source identity and content checksum without creating duplicate published records.

#### Scenario: Unauthorized submission
- **WHEN** a caller without integration authorization submits a record
- **THEN** the service rejects it without storing or publishing the file

#### Scenario: Repeated Drive file
- **WHEN** Muse.AI submits the same Drive file and checksum again
- **THEN** the existing ingestion record is returned without a duplicate catalogue entry

#### Scenario: File changed at same source ID
- **WHEN** the checksum changes for a known Drive file
- **THEN** a new version enters validation without silently replacing a published original

#### Scenario: Request key reused for different content
- **WHEN** an idempotency key is reused with a different source ID or checksum
- **THEN** the service rejects the conflicting submission without changing the prior result

### Requirement: Bounded intake
The system SHALL enforce per-integration request, byte and concurrency limits with explicit errors and without publishing partially uploaded files.

#### Scenario: Upload exceeds size limit
- **WHEN** an authorized upload exceeds its allowed size
- **THEN** the service returns a size error and publishes no record

#### Scenario: Upload quota exceeded
- **WHEN** an integration exceeds its configured request or concurrency quota
- **THEN** the service returns a retryable rate-limit error

#### Scenario: Partial private upload
- **WHEN** private object upload fails before integrity verification
- **THEN** no public record is created and the same source version can be retried safely

### Requirement: Private original storage
The system SHALL store Map and Will originals in their designated private archive locations and SHALL exclude direct object URLs and keys from public catalogue responses.

#### Scenario: Map original uploaded
- **WHEN** an authorized Map upload completes
- **THEN** its original is stored under private `essex-archives/maps/` and anonymous direct access to it is denied

#### Scenario: Will original uploaded
- **WHEN** an authorized Will upload completes
- **THEN** its original is stored under private `essex-archives/wills/` and anonymous direct access to it is denied

### Requirement: Field-level provenance
The system SHALL retain each submitted metadata field's value, evidence link or inference marker, confidence and review history.

#### Scenario: Broad research and inference
- **WHEN** Muse.AI proposes an optional value inferred from web research
- **THEN** the value is stored as inferred and, if published, displayed as estimated

#### Scenario: Conflicting sources
- **WHEN** sources disagree on a file's identity
- **THEN** the record enters review with the conflicting evidence available

### Requirement: Conditional automatic publication
The system SHALL automatically publish a Map or Will only after file integrity, stable identity, duplicate and required metadata checks pass. Identity-critical fields MUST have supporting evidence; inferred identity alone MUST NOT qualify.

#### Scenario: Eligible record
- **WHEN** a submitted file passes all publication checks
- **THEN** the corresponding public catalogue includes its approved metadata and member-only media remains protected

#### Scenario: Unverified identity
- **WHEN** an archive reference or other identity-critical field is inferred without evidence
- **THEN** the record remains unpublished in review

#### Scenario: Duplicate candidate
- **WHEN** a new source appears to describe an existing published item ambiguously
- **THEN** the system holds it for review rather than merging or publishing automatically

#### Scenario: Automatic publication disabled
- **WHEN** the publication switch is off and an otherwise eligible record is submitted
- **THEN** the record remains unpublished until publishing is enabled and eligibility is rechecked

### Requirement: Review and correction
The system SHALL expose unpublished records and validation reasons to authorized reviewers and SHALL preserve an audit trail of publication and corrections.

#### Scenario: Reviewer resolves a conflict
- **WHEN** an authorized reviewer supplies verified identity evidence and approves the record
- **THEN** it can enter the published catalogue with the decision recorded

#### Scenario: Public visitor searches pending record
- **WHEN** a visitor searches for an unpublished ingestion record
- **THEN** it is absent from public results and counts

#### Scenario: Agent resubmits reviewer-corrected field
- **WHEN** Muse.AI resubmits a value that conflicts with a reviewer-approved correction
- **THEN** the approved value is retained and the conflict is queued for review with an audit event

#### Scenario: Member attempts review
- **WHEN** a signed-in member without `OWNER` role requests a pending record or review mutation
- **THEN** the request is denied without disclosing draft metadata or evidence
