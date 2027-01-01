# Shared Design System pin (Phase 1)

This repository pins the Essex Family Research Shared Design System and
Engineering Standards v1.0.0 as generated artifacts. Phase 1 added
pins/checks and documentation only; **no Maps/Wills UI, page markup, CSS or
visual output was switched to shared Menubar/Footer or editorial CSS** at
pin time. Phase 2 (collections chrome adoption) now renders the shared
Menubar/Footer/navigation on `/maps` and `/wills` from the pinned artifacts
through a thin consumer adapter (`src/lib/chrome.ts` +
`src/components/Menubar.astro`); editorial CSS adoption remains Phase 3+
with owner-approved verification.

## Pinned release

- Canonical source: https://github.com/essex-family-research/essexfr-design-system
- Design System version: `1.0.0`
- Engineering Standards version: `1.0.0`
- Source reference: `1.0.0+tree.a84aca5f91bd8f964653c32af6755f2ac662044197bf04b805151ceb1e9b2e21`
- Manifest SHA-256: `0e0eedca6e288217ce1212f4b820b6b1fc3abb3bac959a206d0b54767b9776cd`
- Lock file: `design-system.lock.json`
- Generated artifacts: `src/generated/design-system/` (do not edit by hand)
- Local verifier: `scripts/check-design-system.mjs` (copied from canonical source)

## Commands

```bash
node scripts/check-design-system.mjs
# CI trusted verification against the official manifest:
node scripts/check-design-system.mjs \
  --official-manifest https://raw.githubusercontent.com/essex-family-research/essexfr-design-system/2d772dba86dac0b93a123f2c0e770260beea6d7c/dist/manifest.json
```

CI runs this check in the build gate before `npm run build` (the build gate
runs for every risk level, including low-risk non-UI changes). The URL uses the
immutable canonical Phase 1 commit until the owner merges and creates release
tag `v1.0.0`; switch to the tag URL as part of the release follow-up. The check
is CI-only and is not a runtime/build dependency.

## Updating and rollback

Updates happen only through a dedicated consumer PR using
`npm run export:pin -- --consumer ../collections` in the canonical repository.
Never hand-edit generated files or the lock. Rollback = revert the pin PR (or
restore the previous generated directory, check script and lock) and rerun the
check and existing gates. See `docs/consumer-integration.md` in the canonical
repository.

## Boundaries

- Existing `maps.css` formatting debt remains separate and untouched.
- Chrome adoption reuses existing same-origin auth/profile/community paths
  and the verified member hint; no database, authentication, API contract,
  DNS, routing, deploy or production change. The pinned generated artifacts
  and lock are unchanged (rollback = revert the chrome adoption PR).
- Local Menubar/menubar CSS/Wills footer duplication is retired; shared
  chrome comes only from the pinned artifacts.
- Existing Playwright E2E/visual checks remain the regression gate.
