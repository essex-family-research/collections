# Spec Delta

## Purpose

Admin-only Scalar API reference and OpenAPI document for the collections
backend, kept in exact sync with the real routes by CI.

## ADDED Requirements

### Requirement: Admin-only docs access

The system SHALL serve the Scalar reference page (`GET /api/docs`) and the
OpenAPI document (`GET /api/docs/openapi.json`) only to a human actor with a
current ADMIN grant, verified by the existing assertion verification
(signature, audience, expiry, action, single-use nonce claim) plus the
studio authorize current-grant check on every request.

#### Scenario: Guest requests docs

- **WHEN** a request without a valid Admin assertion asks for the page or
  the spec
- **THEN** the response is 401 with `Cache-Control: no-store` and noindex,
  and the body contains no spec content and no Scalar bundle reference

#### Scenario: Member or Editor requests docs

- **WHEN** a member identity ticket, an EDITOR grant, a Muse actor or a
  studio-service assertion asks for the page or the spec
- **THEN** the response is 401/403 with no spec content in the body

#### Scenario: Admin requests docs

- **WHEN** a human ADMIN assertion passes verification and studio authorize
  confirms the current grant
- **THEN** the page returns 200 with the Scalar reference and the spec
  endpoint returns the OpenAPI 3.1 JSON, both `no-store` and noindex

#### Scenario: Authorization infrastructure unavailable

- **WHEN** the assertion secret, nonce store or studio authorize is
  unconfigured or unavailable
- **THEN** both routes fail closed with 503 and no spec bytes

### Requirement: Self-hosted Scalar, no third-party egress

The reference SHALL load Scalar only from the pinned installed
`@scalar/api-reference` package (no CDN), SHALL NOT configure a Scalar
proxy, SHALL disable auth persistence and telemetry, and SHALL send try-it
requests same-origin only.

#### Scenario: Try-it request

- **WHEN** an Admin supplies fresh assertion headers in the Scalar auth UI
  and sends a try-it request
- **THEN** the request goes directly to this origin with those headers,
  nothing is persisted, and no Scalar host is contacted

### Requirement: OpenAPI accuracy and anti-drift

The OpenAPI document SHALL describe only implemented endpoints with their
real methods, parameters and status codes, SHALL contain no secrets,
storage keys, presigned URLs or credential examples, and CI SHALL fail
when a real API route is undocumented (without a reasoned omission
allowlist entry) or a documented operation does not exist.

#### Scenario: New route added without docs

- **WHEN** a route is added under `src/pages/api/` without an OpenAPI entry
  or a reasoned omission
- **THEN** the unit test suite fails

#### Scenario: Documented operation removed from code

- **WHEN** an operation remains in the OpenAPI document after its route is
  deleted
- **THEN** the unit test suite fails
