# Spec Delta

## Purpose

Lets visitors enter the existing member sign-in flow from a Will record and lets authorized members view or download its original PDF through a protected service.

## ADDED Requirements

### Requirement: Protected document entry
The Wills client SHALL request original PDF bytes only through the collections-owned same-origin `GET/HEAD /api/wills/{id}/pdf?download=0|1` endpoint, backed by the private `ARCHIVES` R2 binding, and SHALL NOT expose an R2 URL, storage key, or presigned URL.

#### Scenario: Enforcement order
- **WHEN** a request reaches the document endpoint
- **THEN** it is evaluated in this fixed fail-closed order: catalogue flag off => 503, unverified identity => 401 before any lookup, rate limit => 429, invalid identifier => 400, missing database or R2 binding => 503, unknown, unpublished, or held document => 404

#### Scenario: Guest selects View or Download
- **WHEN** an unsigned visitor selects View or Download for an available Will
- **THEN** the client opens the platform sign-in flow with a safe return target for that Will and action, and the endpoint itself would return 401 for the unsigned byte request

#### Scenario: Direct host byte request
- **WHEN** a request reaches the document endpoint without a valid signed identity header
- **THEN** it receives an uncached 401 before any document lookup and no storage key is revealed

#### Scenario: Held document (DOCX original)
- **WHEN** a document mapping row is in the `held` state (for example an imported DOCX original)
- **THEN** the endpoint returns 404 and no bytes, while the catalogue row itself may still be listed

#### Scenario: Missing PDF
- **WHEN** a public Will record has no available PDF
- **THEN** View and Download are unavailable and the UI explains why

### Requirement: Byte serving semantics
The document endpoint SHALL serve single byte ranges (start/end, open-ended, and suffix), conditional revalidation, and HEAD probes, and SHALL emit a keyless audit line for every access.

#### Scenario: Response headers
- **WHEN** the endpoint returns 200, 206, 304, or HEAD for an available document
- **THEN** every response carries the stored mime type, inline or attachment disposition chosen by the `download` parameter, `Accept-Ranges: bytes`, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`

#### Scenario: Keyless audit line
- **WHEN** the endpoint completes any request
- **THEN** it logs one JSON line with the event name, subject, Will ID, status, and whether a range was requested, and the storage key never appears in the log or response

#### Scenario: Range request
- **WHEN** an authorized member requests a satisfiable single byte range
- **THEN** the endpoint responds 206 with `Content-Range`, the ranged bytes, and private no-store headers

#### Scenario: Unsatisfiable range
- **WHEN** the requested range cannot be satisfied (including multi-range or malformed specs)
- **THEN** the endpoint responds 416 with `Content-Range: bytes */<size>` and no body

#### Scenario: Conditional revalidation
- **WHEN** an authorized request carries an `If-None-Match` matching the current entity tag
- **THEN** the endpoint responds 304 without a body and without re-serving bytes

#### Scenario: HEAD probe
- **WHEN** an authorized member sends HEAD to an available document
- **THEN** the endpoint returns the full response headers, including length and disposition, with no body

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
