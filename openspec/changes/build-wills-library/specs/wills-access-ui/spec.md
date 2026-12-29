# Spec Delta

## Purpose

Lets visitors enter the existing member sign-in flow from a Will record and lets authorized members view or download its original PDF through a protected service.

## ADDED Requirements

### Requirement: Protected document entry
The Wills client SHALL request original PDF bytes only through the same-origin protected document endpoint and SHALL NOT expose an R2 URL or storage key.

#### Scenario: Guest selects View or Download
- **WHEN** an unsigned visitor selects View or Download for an available Will
- **THEN** the client opens the platform sign-in flow with a safe return target for that Will and action

#### Scenario: Missing PDF
- **WHEN** a public Will record has no available PDF
- **THEN** View and Download are unavailable and the UI explains why

### Requirement: Safe sign-in return
The Wills client SHALL preserve Will ID, action, and catalogue query/filter/sort state through sign-in using only an allowlisted same-origin return path.

#### Scenario: Successful return
- **WHEN** sign-in completes for a visitor who selected a Will
- **THEN** the visitor returns to that Will with the prior catalogue state and can retry the selected action

#### Scenario: Malicious return target
- **WHEN** a return target contains an external origin or unsupported path
- **THEN** the client rejects it and falls back to the Wills landing page

### Requirement: PDF viewing and download feedback
The Wills client SHALL use its PDF viewer for View, request attachment disposition for Download, and show distinct sign-in, forbidden, missing, temporary failure, and expired-session states.

#### Scenario: Valid member opens a Will
- **WHEN** the protected endpoint returns an authorized PDF
- **THEN** the viewer displays the original file and the Download action remains available

#### Scenario: Session expires during viewing
- **WHEN** a later PDF range request is denied because the session expired
- **THEN** the viewer stops loading and offers the sign-in return flow without exposing partial private URL details

#### Scenario: Service unavailable
- **WHEN** the protected endpoint returns a temporary failure
- **THEN** the client shows a retryable error without fabricating PDF content

### Requirement: Accessible document controls
The Wills viewer SHALL support keyboard operation, visible focus, an accessible close control, and reduced-motion preferences.

#### Scenario: Keyboard viewer use
- **WHEN** a keyboard user opens and closes the viewer
- **THEN** focus moves into the viewer, remains within its active controls, and returns to the invoking control on close
