# Spec Delta
## Purpose
Maps presents the supplied mockup's catalogue and viewer with real data and protected member media.
## ADDED Requirements
### Requirement: Real responsive Maps catalogue
The system SHALL render approved published Maps metadata from Neon with search, Place/Archive/Century filters, requested sorts, grid/list, cards and exact empty state, without sample rows.
#### Scenario: Guest discovery
- **WHEN** a guest searches by place
- **THEN** matching published metadata appears and Draft/Needs review rows do not
#### Scenario: No match
- **WHEN** filters yield zero rows
- **THEN** “No maps match that search.” and clear-all appear
#### Scenario: Viewports
- **WHEN** tested at desktop, tablet and mobile widths
- **THEN** the mockup inventory is present, readable and has no horizontal scroll
### Requirement: Protected full-screen viewer
The system SHALL provide details, previous/next, zoom, pan, rotation, fit, visual adjustments, keyboard access, tooltips and accessible names, with a rights-cleared blurred guest card derivative, protected member preview/full image and allowed download.
#### Scenario: Guest View or Download
- **WHEN** a guest presses either control or the blurred Map card image
- **THEN** Community sign-in/registration opens and returns to the exact map without loading a full image, zooming the blurred image or exposing original file bytes
#### Scenario: Member viewer
- **WHEN** a signed MEMBER opens a published Map
- **THEN** protected images load through collections Worker and viewer controls operate without changing the downloaded original
#### Scenario: Download rights denied
- **WHEN** an asset's rights are unknown or restricted
- **THEN** download is denied even if map metadata is published
### Requirement: Current site shell
The system SHALL keep existing navigation/routing and use white, burgundy `#8b071c`, black primary controls and Lucide icons.
#### Scenario: Legacy prototype nav
- **WHEN** Maps loads
- **THEN** the prototype's old nav and fake toasts do not replace site routes or real actions
