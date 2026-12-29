# Proposal

## Why

Visitors need a searchable catalogue of historic Essex maps while original images remain available only to signed-in members. The supplied `docs/Maps.tar.gz` is a visual prototype with five hard-coded records and directly linked image files, not a secure production catalogue.

## What Changes

- Add a responsive Maps page based on the mockup, with public search, filters, grid/list results, details and shareable state.
- Serve the page shell statically and public catalogue data through bounded dynamic Neon-backed APIs.
- Use the installed OpenSeadragon 6.1.1 for member-only high-resolution viewing and protected download of originals stored in private R2 bucket `essex-archives/maps/`.
- Reuse the Wills same-host sign-in return pattern and platform-owned Better Auth authorization. Coordinate private image/tile transport and routing with a separately owned platform change.
- Expose an import-ready published catalogue and private asset mapping; automated ingestion itself belongs to `automate-maps-wills-ingestion`.

## Capabilities

### New Capabilities

- `maps-catalogue`: Public map discovery, metadata, search, filters and detail presentation.
- `maps-access-ui`: Member entry, OpenSeadragon viewing, download and sign-in return behavior.

### Modified Capabilities

None. The Wills change is still in progress and its specs are not durable main specs.

## Impact

- Expected risk: Critical if authorization, private media routing or schema is changed; actual diff classification sets the floor.
- Security boundary: visitors see approved metadata and bounded low-resolution previews; original bytes and tiles in private `essex-archives/maps/` and their storage keys are served only after server-side member checks.
- Likely code: `src/pages/maps*`, `src/pages/api/maps/*`, map UI/server modules, migrations and tests. OpenSeadragon and Neon clients are already installed. Platform auth, private storage and same-host routing are external dependencies.
- Out of scope: editing `essexfr-platform`, implementing Better Auth anew, publishing mockup records as verified archive data, automated Drive/Muse.AI ingestion, and changing delivery policy or production credentials.
