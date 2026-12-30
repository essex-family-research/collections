# Spec Delta
## Purpose
Collections supplies real versioned administrative data and actions to the separate platform Admin page.
## ADDED Requirements
### Requirement: Server-authorized Admin connection
The system SHALL validate a platform-signed `collections-admin-v1` actor assertion and current Admin/Editor grant on every administrative operation, with a studio current-grant check on every mutation; Muse uses a revocable scoped Editor grant and cannot modify its own grant. Studio owns OWNER-to-Admin compatibility and real Admin bootstrap; collections shall reject the legacy Wills ticket for Admin writes.
#### Scenario: Unauthorized caller
- **WHEN** guest, MEMBER alone, direct-host caller or invalid ticket calls `/api/admin/wills`
- **THEN** the request fails 401 or 403 without draft or evidence leakage
#### Scenario: Editor and Admin
- **WHEN** Editor changes a Will or Admin changes a publish switch
- **THEN** the authorized action succeeds with audit; Editor changing a switch fails 403
### Requirement: Real overview and lists
The system SHALL expose real Wills/Maps catalogue counts via internal `/api/admin/stats` for studio Overview and paged searchable records with PUBLISHED/DRAFT/NEEDS_REVIEW/UNPUBLISHED status and card fields. Studio owns the final Overview and review waiting count.
#### Scenario: Count consistency
- **WHEN** an open review item is created or closed
- **THEN** pendingReview and review-list open total agree without a fabricated value
#### Scenario: Search filters
- **WHEN** Admin searches Wills surname/parish/reference or Maps title/place with status
- **THEN** only matching real records and a stable next cursor return
### Requirement: Complete record operations
The system SHALL provide versioned detail, create, update, tombstone, publish and unpublish for all Will/Map fields and ordered attachments defined in design, using quoted version preconditions and actor-scoped one-day UUID idempotency keys; repeat lookup precedes stale precondition checking.
#### Scenario: Manual recovery
- **WHEN** an Editor creates and publishes an evidenced Map via Admin
- **THEN** its real record appears in the catalogue with auditable actor and rights-gated assets
#### Scenario: Stale update or delete
- **WHEN** an outdated revision is submitted or a record is tombstoned
- **THEN** the outdated action returns 409 or the tombstone immediately removes metadata and file access
### Requirement: Persisted controls, activity and export
The system SHALL consult studio-owned Blog/Wills/Maps switches that default OFF and fail closed, contribute eligibility to studio review and real activity composition, and export real Wills/Maps rows in CSV/JSON without secrets. Collections SHALL NOT fabricate or persist a competing authoritative switch, queue or activity signal.
#### Scenario: Telemetry unavailable
- **WHEN** Muse telemetry cannot be read
- **THEN** activity state is unknown, never a simulated working state
#### Scenario: No AI available
- **WHEN** Admin exports Wills/Maps and uses manual CRUD
- **THEN** current real rows and attachment metadata are exportable and usable without Muse
### Requirement: Private file transport
The system SHALL stage JPG/PNG/PDF/DOCX through `/uploads`, `/uploads/{id}/content`, `/uploads/{id}/complete` with checksum completion and 25 MiB/file, 100 MiB/record limits, then serve protected files through collections Worker R2 binding without public or presigned links.
#### Scenario: Guest and restricted rights
- **WHEN** a guest or MEMBER requests an unknown-rights asset
- **THEN** no bytes are served; the guest is routed to sign-in from the UI and MEMBER receives denial
#### Scenario: Oversize or partial
- **WHEN** upload exceeds a bound or completion checksum fails
- **THEN** 413 or 409 is returned and no public asset is created

### Requirement: Distinct public derivative and private Map media contracts
The system SHALL expose a public blurred Map derivative route only for rights-cleared published Maps and SHALL keep member preview, full image, tiles and download on separate authenticated routes. The contract fixtures SHALL prove both outcomes for the same record.
#### Scenario: Public derivative fixture
- **WHEN** an anonymous fixture requests the blurred-preview route for a rights-cleared published Map
- **THEN** it receives only a strongly blurred approximately 320-pixel derivative, never the original or a private object path
#### Scenario: Original denial fixture
- **WHEN** the same anonymous fixture requests the member preview/full-image/download route
- **THEN** it receives 401 or 403 with no file bytes
#### Scenario: Unclear-rights fixture
- **WHEN** a Map has unknown public image rights
- **THEN** the blurred-preview route returns no image and its card uses a placeholder, even if its metadata is published
