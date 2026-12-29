# Wills page: mockup deviations

Source: `docs/Wills+Cards+Redesign.tar.gz` (`App.tsx`, `index.css`). The page
keeps the mockup's layout, spacing, colors, card/list switch, chips, filters,
detail panel, and compact mobile presentation. These differences are deliberate:

| Area | Mockup | Collections page | Reason |
| --- | --- | --- | --- |
| Rendering | React, Tailwind and `lucide-react` | Prerendered Astro shell, vanilla TypeScript, plain CSS and local SVG | Smaller initial payload; the catalogue API supplies dynamic results. |
| Fonts | Google Fonts `Instrument Sans` import | System font stack | Avoids a third-party font request and extra render delay. |
| Results | Fourteen hardcoded sample rows and client-side `includes` filtering | Public `/api/wills/search` and `/api/wills/facets` contracts | Search ranking, publication state and pagination are server-owned. No sample rows ship in page HTML. |
| Sort | Surname and year only | Adds Relevance when a query is present | Makes ranked search explicit while preserving the mockup's browse default. |
| Pagination | All mock rows shown at once | Previous/Next cursor controls | Bounded database queries and response size. |
| Navigation | `Maps` and `Learning` appear as decorative text | Same labels remain noninteractive | Their destination routes are outside this page's approved scope. |
| Card actions | `View` opens record details; `Download` fabricates a text-only PDF | `Details` opens record details; Download requests the protected original PDF; View PDF is inside the detail panel | Clearer distinction between public metadata and member-only document access. The mockup's generated PDF is discarded. |
| PDF availability | Every row appears downloadable | `hasPdf=false` disables document controls with an accessible explanation | Avoids offering a missing document. |
| Detail | Local modal state | Shareable `will` URL state; Escape/Back close the dialog | Direct links and sign-in return retain context. |
| Errors | Empty state only | Loading, 400, 429 and 503 states, retry and live announcement | Public search can be unavailable or rate limited. |

The archive is a visual and interaction reference, not an approved data source.
Its sample county and occupation labels are not imported into the catalogue.

## Verification

`tests/e2e/wills-catalogue.spec.ts` captures desktop and mobile screenshots and
tests search, filters, list/grid, cursor pagination, deep links (including a
record outside the first results page), Back/Escape,
empty and error states, and keyboard-accessible status updates against contract
fixtures. The tests use mocked endpoints because production catalogue data and
the companion platform PDF route are separate release dependencies.

The public search contract supports `GET /api/wills/search?id=<opaque id>` for
an exact published-only metadata lookup. The page uses it for a deep link whose
Will is absent from the current result page. An unpublished or unknown ID still
produces a recoverable not-found panel.
