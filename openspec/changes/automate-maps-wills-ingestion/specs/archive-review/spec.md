# Spec Delta
## Purpose
The platform Admin consumes collections review data and decisions without a second reviewer interface.
## ADDED Requirements
### Requirement: Evidence-backed review item
The system SHALL supply target evidence and versioned decisions for studio-owned Will/Map/Privacy HeldItems with question, reason, Muse proposal, evidence, status and revision; studio exposes the only Admin/Editor review UI and queue.
#### Scenario: Research failure
- **WHEN** Muse cannot resolve an identity after documented research
- **THEN** one open item includes evidence and a proposed decision
#### Scenario: Edit first
- **WHEN** Admin chooses Edit first
- **THEN** the current record and evidence load without deciding the item
### Requirement: Safe decision and audit
The system SHALL apply studio Approve/Reject through an idempotent cross-repo decision protocol with revision checks, actor identity, before/after audit and human-correction protection; failed collections transition leaves the studio item OPEN.
#### Scenario: Muse's own item
- **WHEN** Muse attempts to approve its own held submission
- **THEN** 403 is returned and the item remains open
#### Scenario: Reviewer correction
- **WHEN** a human correction conflicts with later Muse resubmission
- **THEN** the correction remains and a new conflict is held
#### Scenario: Takedown
- **WHEN** authorized Editor unpublishes or tombstones a record
- **THEN** catalogue and asset reads stop immediately and the reason/actor are audited
