# Design

## Context

Admin routes verify the platform-minted assertion, then ask studio
authorize (`POST /api/admin/authorize`) for the current grant on every
request; unavailable infrastructure is 503 with no write. Studio
(`editorial-studio-preview`) guards every `/api/*` with
`checkInternalSecret`: header `x-internal-secret` must equal its
`INTERNAL_BINDING_SECRET` (missing/short ⇒ 503, mismatch ⇒ 401 on
authorize). Collections previously sent no header on the service-binding
path and a differently named header on the URL path.

## Goals / Non-Goals

**Goals:** every studio authorize call carries the credential header studio
actually checks; no request is ever sent without a valid-shaped credential;
fail-closed behaviour preserved (503, no write).

**Non-Goals:** changing studio, rotating/placing secrets, new auth
mechanisms, touching other bindings/flags.

## Decisions

### One credential, two paths, checked before any fetch

`studioAuthorizer` reads `env.STUDIO_SERVICE_CREDENTIAL` first and throws
`"studio authorize not configured"` unless it is a string of length ≥ 16 —
the same error the existing caller already maps to 503. This runs before
binding or URL dispatch, so neither path can fire a request with a missing
or too-short secret (previously the binding path fired with no header and
the URL path required only non-emptiness).

### Header name `x-internal-secret` on both paths

The request `init` is built once with
`x-internal-secret: STUDIO_SERVICE_CREDENTIAL` and used for both
`env.STUDIO.fetch` and `fetch(STUDIO_AUTHORIZE_URL)`. A service binding
does not identify the caller to studio, so the header requirement is
identical on both paths. `x-essex-service-credential` is removed; it was
never checked by studio. Value parity: `STUDIO_SERVICE_CREDENTIAL`
(collections) == `INTERNAL_BINDING_SECRET` (studio) — same shared value,
different env names, rotated together.

### Bind the current studio Worker in `cloudflare.config.ts`

`STUDIO: bindings.worker({ worker: "editorial-studio-preview" })` matches
the service target platform already binds (typed
`bindings.worker({ worker })` in `@cloudflare/config`). The binding makes
the primary path real; the secret header still guards it. At studio
production cutover, the binding target and the secret are retargeted and
rotated together (commented in the config).

### Tests: synthetic credential, stubbed transports

Unit tests build the credential with the existing `join("-")` test style
(no literal secret), capture binding `fetch` calls directly, and stub
`globalThis.fetch` with `try/finally` restoration for the URL path —
proving header presence, old-header absence, fail-closed no-fetch, and the
403 vs 401/503 split without any network access.
