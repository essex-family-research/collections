# Spec Delta

## Purpose

The studio current-grant check must authenticate to studio's internal-secret
guard on every path, fail-closed before any network call.

## ADDED Requirements

### Requirement: Studio authorize credential on every path

The system SHALL require `STUDIO_SERVICE_CREDENTIAL` to be a string of at
least 16 characters before issuing any studio authorize call, and SHALL send
it as header `x-internal-secret` on both the `STUDIO` service-binding path
and the `STUDIO_AUTHORIZE_URL` path. The system SHALL NOT send any other
credential header name (the former `x-essex-service-credential` is removed).

#### Scenario: Binding path authorize call

- **WHEN** the environment provides an `STUDIO` service binding and a
  credential of at least 16 characters
- **THEN** the authorize call is a `POST` to
  `https://studio.internal/api/admin/authorize` whose headers include
  `x-internal-secret` with the credential and do not include
  `x-essex-service-credential`

#### Scenario: URL path authorize call

- **WHEN** the environment provides `STUDIO_AUTHORIZE_URL` and a credential
  of at least 16 characters but no binding
- **THEN** the fetch to that URL includes `x-internal-secret` with the
  credential and does not include `x-essex-service-credential`

#### Scenario: Missing or short credential

- **WHEN** `STUDIO_SERVICE_CREDENTIAL` is absent, not a string, or shorter
  than 16 characters, on either a binding-configured or URL-configured
  environment
- **THEN** the authorizer throws before any binding or global fetch is
  invoked, and the request fails closed 503 with no write

### Requirement: Fail-closed authorize outcomes preserved

The system SHALL map a studio 403 authorize response to
`{allowed: false, ...}` and SHALL propagate 401 and 503 responses as errors
(fail-closed 503 upstream, never an allow).

#### Scenario: Studio denies the grant

- **WHEN** studio responds 403 to the authorize call
- **THEN** the result is `allowed: false` with null role and grantVersion

#### Scenario: Studio rejects or is unavailable

- **WHEN** studio responds 401 or 503 to the authorize call
- **THEN** the authorizer throws and the Admin request fails closed

### Requirement: Binding target documented and parity-preserved

The system SHALL declare the `STUDIO` binding in `cloudflare.config.ts`
targeting Worker `editorial-studio-preview` (the same target platform
binds), SHALL leave every other binding and flag unchanged, and SHALL
document value parity: `STUDIO_SERVICE_CREDENTIAL` here equals studio's
`INTERNAL_BINDING_SECRET` (same shared value, different env names; rotate
together).

#### Scenario: Configuration review

- **WHEN** the diff of `cloudflare.config.ts` is inspected
- **THEN** it adds only the `STUDIO` worker binding and its comment, with
  `SESSION`, `ARCHIVES`, `ASSETS` and `WILLS_CATALOGUE_ENABLED` byte-equal
  to before
