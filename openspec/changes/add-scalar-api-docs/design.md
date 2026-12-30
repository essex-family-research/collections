# Design

## Context

Admin routes verify a platform-minted assertion (`verifyAdminActor`:
signature/audience/expiry/action, single-use nonce claimed in durable
storage) and then ask studio authorize for the current grant on every
request; unavailable infrastructure is 503 with no write. Assertions live
at most 60 seconds and are single-use, so a browser page cannot fetch the
spec with assertion headers it does not hold, and each try-it request needs
a freshly minted assertion.

## Goals / Non-Goals

**Goals:** accurate OpenAPI for every real API route; Scalar try-it
same-origin; page and spec Admin-only and fail-closed; drift fails CI.

**Non-Goals:** new auth mechanism, platform/studio changes, public docs,
enabling switches, documenting HTML pages.

## Decisions

### Gate: existing assertion + studio authorize, ADMIN only

`requireDocsAdmin` (`src/lib/api-docs/docs.ts`) reuses `verifyAdminActor`
with action `CATALOGUE_READ` — the read action the platform already mints
and studio already authorizes — with the same DB nonce claim and
`studioAuthorizer` as Admin routes, plus the same per-IP rate guard. After
authorize it additionally requires role `ADMIN`, actor kind `USER`, and no
`service` claim, so EDITOR, Muse, member tickets and studio-service
assertions are 403. A dedicated `DOCS_READ` action is cleaner long-term but
would fail closed everywhere until the platform mints it and studio
authorizes it; reusing the read action with a stricter local role check
does not widen access (docs are stricter than the catalogue read itself).
Recorded as a follow-up, not silently assumed.

### Page embeds the spec; spec endpoint is separately gated

Scalar is configured with `content` (the OpenAPI object embedded only in
the authorized Admin page) instead of a spec URL, because a browser fetch
of `/api/docs/openapi.json` cannot carry assertion headers. The endpoint
still exists for tooling, behind the identical gate. Spec JSON is
`<`-escaped inside its script element.

### No bundle/spec reference in error bodies

Verified empirically: Astro extracts a statically imported Scalar
stylesheet into `<head>` even for error renders, so the CSS is imported as
an inline string (`?inline`) and emitted only for authorized Admins, and
the Scalar script tag is conditional (absent from guest HTML). Guest
response bodies contain neither spec text nor any `_astro` Scalar asset
reference. The bundle asset itself is generic open-source code with no
spec/secret; like all hashed assets it is fetchable if its URL is known,
but the URL is only disclosed to authorized Admins.

### Scalar configuration

Pinned `@scalar/api-reference` exact version (MIT, verified from
`node_modules/@scalar/api-reference/package.json`), bundled by Vite from
the installed package — no CDN. `persistAuth: false`, `telemetry: false`,
`proxyUrl: ""`, all `externalUrls` blanked (the package defaults point at
Scalar hosts), `hideClientButton: true`, `showDeveloperTools: "never"`,
preferred security schemes are the two Admin assertion headers (values
supplied at runtime in the auth UI, never embedded or persisted). A
same-origin CSP (`connect-src 'self'`, `frame-ancestors 'none'`) on the
page makes proxy/telemetry egress impossible from the reference.

### Anti-drift

`tests/unit/api-docs.test.mjs` enumerates `src/pages/api/**/*.{ts,astro}`,
derives paths (`[id]` → `{id}`, `index` → directory, `openapi.json.ts` →
`/api/docs/openapi.json`) and exported methods (`.astro` page = GET), and
compares both directions against the OpenAPI document. Omissions require
an allowlist entry with a reason; there are currently none — internal
studio-service endpoints are documented and labelled service-only, which is
safe because the whole document is Admin-only.

## Risks

- Bundle size: Scalar adds several MB of hashed JS assets (only loaded by
  the Admin docs page; Worker bundle is unaffected). Measured sizes are
  recorded in `docs/api-docs.md`.
- Try-it ergonomics: single-use 60-second assertions mean an Admin must
  paste a fresh assertion+signature per request until the platform offers
  a docs minting/proxy flow. Documented in the spec description; not a
  reason to weaken the gate.
- Real-browser/Admin-session verification needs provisioned assertion,
  studio authorize and nonce DB; until then only synthetic-fixture tests
  and guest probes are evidence.
