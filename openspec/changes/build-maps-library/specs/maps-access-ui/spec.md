# Spec Delta

## Purpose

Lets authenticated members inspect high-resolution historic maps and download originals through protected access while preserving useful sign-in return state.

## ADDED Requirements

### Requirement: Member-only original access
The system SHALL serve original map images, high-resolution tiles and downloads only after a server-side member authorization check on each protected request.

#### Scenario: Guest requests a tile directly
- **WHEN** an anonymous client requests a protected tile URL directly
- **THEN** the service denies the bytes without exposing a storage key

#### Scenario: Member views and downloads
- **WHEN** an authorized member selects View or Download on an available map
- **THEN** the viewer loads protected image data or a download of the original file

#### Scenario: Session expires during viewing
- **WHEN** authorization fails on a later tile request
- **THEN** loading stops and the client offers sign-in again

### Requirement: Safe sign-in return
The Maps client SHALL preserve map identity, chosen action and catalogue state through sign-in using only an allowlisted same-origin return path.

#### Scenario: Guest chooses View
- **WHEN** a guest selects View on a map
- **THEN** sign-in starts with a safe return target for that map and action

#### Scenario: External return target
- **WHEN** a return target points outside the allowed Maps path
- **THEN** the client rejects it and falls back to the Maps landing page

### Requirement: Accessible viewer and controls
The Maps viewer SHALL support keyboard operation, focus management, zoom, pan, rotation, reset and readable map details.

#### Scenario: Keyboard viewer use
- **WHEN** a keyboard user opens and closes the viewer
- **THEN** focus enters the viewer and returns to the invoking control on close

#### Scenario: Protected media unavailable
- **WHEN** the media service temporarily fails
- **THEN** the viewer shows a retryable error without fabricating image content
