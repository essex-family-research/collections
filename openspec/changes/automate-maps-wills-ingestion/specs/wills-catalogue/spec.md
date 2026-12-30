# Spec Delta
## ADDED Requirements
### Requirement: Published Will metadata discovery
The system SHALL return only approved published Will metadata to guests and members through the frozen public catalogue contract; private files, drafts and held evidence remain inaccessible without authorization. This supersedes the member-only metadata requirement in `build-wills-library` while retaining MEMBER-only PDF access.
#### Scenario: Guest searches a published Will
- **WHEN** a guest searches by surname, parish or reference
- **THEN** published public fields appear without any PDF bytes or R2 key
#### Scenario: Guest opens protected PDF
- **WHEN** a guest presses View or Download on a Will
- **THEN** Community sign-in/registration returns to that Will, and the document endpoint denies unauthenticated bytes
#### Scenario: Draft not public
- **WHEN** a guest searches for a draft or Needs review Will
- **THEN** the record is absent from results and public counts
