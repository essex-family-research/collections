# Spec Delta
## ADDED Requirements
### Requirement: Rights-cleared blurred guest Map preview
The system SHALL show guests a server-generated, strongly blurred Map derivative of approximately 320 pixels only when documented rights permit public image display or public-domain status is evidenced, using a `no-store` Worker response from private storage. It SHALL downsample and blur into new pixels, never expose a recoverable original or rely on a removable client-side blur. This supersedes both the public clear preview in `build-maps-library` and the placeholder-only interim plan.
#### Scenario: Eligible published Map card
- **WHEN** a guest loads a PUBLISHED Map with evidenced permission for public image display
- **THEN** the public blurred-preview route returns only the approximately 320-pixel blurred derivative and the card shows real approved metadata
#### Scenario: Unknown or restricted public image rights
- **WHEN** a guest loads a Map whose public image display rights are unknown or restricted
- **THEN** the card uses a non-archive placeholder and the blurred-preview route returns no image bytes
#### Scenario: Guest clicks blurred image
- **WHEN** a guest clicks the blurred card image
- **THEN** Community sign-in/registration is offered with return to the exact Map, without zoom or unauthenticated full-image access
#### Scenario: Guest requests private preview or original
- **WHEN** a guest directly requests the distinct member preview, tile, full-image or download route
- **THEN** authorization denies all protected bytes and exposes no R2 key or presigned URL
#### Scenario: Rights withdrawal
- **WHEN** a Map is unpublished, deleted or its public-image permission is withdrawn
- **THEN** the public route rechecks eligibility, returns no image and uses no-store so browser/CDN copies are not retained
### Requirement: Protected member Map media
The system SHALL serve member preview, full image and allowed download through authenticated collections Worker routes from private R2, separately from the blurred public derivative.
#### Scenario: Member preview
- **WHEN** a signed MEMBER requests a PUBLISHED Map preview allowed by the record and asset rights
- **THEN** collections Worker serves it without exposing the original object key
