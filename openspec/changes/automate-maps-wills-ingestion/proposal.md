# Proposal: Maps and Wills data connection

## Why
Muse operates the catalogues; the platform Admin needs real collections data and manual recovery without AI. Freeze the shared contract before parallel coding.

## What Changes
- Deliver Maps from the complete mockup inventory in `design.md`, backed by real Neon data; retain the current shell and Wills page.
- Expose published Wills/Maps metadata to guests; gate View and permitted Download through Community sign-in and return to the exact record. Only rights-cleared Maps may show a strongly blurred public card derivative; Wills cards keep their current design.
- Supply platform Admin v26 with collections-owned catalogue counts, CRUD, review target data/decisions, eligibility, protected assets and export; studio owns the browser Overview, review queue, switches and Muse activity. Admin UI and account bootstrap remain in `essexfr-platform`.
- Model one record with many assets and three Muse ingestion channels; pilot 15 Robson Wills/59 files before scaling to the 307-folder, 1,791-file, 5.13-GB Drive corpus.

## Capabilities
### New Capabilities
- `archive-ingestion`: manifests, evidence, assets, rights and controlled publication.
- `admin-connection`: authenticated collections data and mutation contract for platform Admin.
- `archive-review`: durable review, audit and takedown data.
- `maps-page`: Maps UI and protected viewer acceptance.

- `wills-catalogue`: published metadata becomes guest-readable while protected PDF remains MEMBER-only.
- `maps-catalogue`: eligible Maps show an irreversibly blurred, server-generated public derivative to guests; unclear rights use a placeholder, while originals remain member-gated.

## Relationship
This change is the single contract freeze point. `build-maps-library` owns earlier Maps planning, `build-wills-library` the existing Wills page/search/facets/PDF, and `establish-autonomous-ci-cd` delivery policy. New guest metadata and collections-owned Maps media decisions here supersede conflicting old assumptions; integration reconciles them before code. No Admin UI is planned in collections.

## Impact
Implementation touches schema, roles, R2 and publication and needs actual-diff risk classification. Production Neon migration, catalogue/auto-publish enablement, access changes, new costs and production deploy are owner gates. This planning change touches no implementation or production state.
