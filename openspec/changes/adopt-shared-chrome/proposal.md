# Proposal

## Why

Collections `/maps` and `/wills` still shipped a local copy of the Menubar
(`src/components/Menubar.astro`, `src/styles/menubar.css`), a local
navigation/footer implementation and a local Wills footer, even though the
Shared Design System v1.0.0 artifacts are already pinned under
`src/generated/design-system/`. That duplication drifts from the canonical
Menubar/Footer/navigation config and behaviour (current state, mobile panel,
focus/Escape/inert, session hook) and keeps two sources of truth.

## What Changes

- `src/lib/chrome.ts` (new): thin consumer adapter over the pinned generated
  Astro adapter (`renderMenubar`, `renderFooter`, `menubarCss`,
  `footerCss`, `menubarScript`). Supplies collections' same-origin
  auth/profile/community destinations, the real SSR guest/member state from
  the verified identity hint, and the Collections trigger / mega big-link
  current state on `/maps` and `/wills` (canonical navigation model only
  marks home/learning/mysteries active).
- `src/components/Menubar.astro`: reduced to an adapter fragment rendering
  the canonical Menubar; all local markup, navigation, dropdown script and
  styles are removed.
- `src/styles/menubar.css`: retired. `src/styles/shell.css` keeps only the
  collection pages' 1280/22/16 page shell, breadcrumb, and host integration
  rules for the canonical stylesheet (fixed-bar offset because breadcrumb
  sits above `<main>`, box-sizing for the canonical header/footer, menu-open
  overflow clipping, short-viewport panel scroll, reduced-motion).
- `src/pages/maps.astro` and `src/pages/wills.astro`: import generated
  `tokens.css`, mount canonical `menubarCss`/`footerCss` in `<head>`,
  render the canonical Footer (replacing the local `.w-footer` on Wills and
  adding the shared Footer to Maps), and emit the canonical
  `menubar-behaviour` script after `.page-behind`.
- `src/styles/wills.css`: local `.w-footer` styles removed.
- `public/collections/`: add the canonical logo assets referenced by the
  shared chrome (`wood-logo-288.webp`, `wood-logo-144.webp`, `logo-wood.svg`);
  `chrome.ts` serves them under `/collections/*`.
- Tests: update `tests/e2e/menubar.spec.ts` intentionally for canonical
  markup/links/mobile panel and add canonical adoption assertions; add
  `tests/unit/chrome-adoption.test.mjs` proving generated renderers/config
  are used and no duplicate local chrome remains.
- Docs/OpenSpec: update `AGENTS.md` and `docs/design-system-pin.md`; add
  this OpenSpec change. `openspec/config.yaml` is intentionally left
  unchanged because it is policy-manifest protected (editing it triggers a
  Critical policy-update review through `.github/ci/policy-manifest.json`).

## Capabilities

### New Capabilities

- `shared-chrome`: collections `/maps` and `/wills` render the shared
  design-system Menubar, Footer and navigation config through a thin
  consumer adapter, with honest guest/member states and collection current
  state.

### Modified Capabilities

None.

## Impact

- Expected risk: frontend/UI change (medium). No database, API contract,
  authentication, DNS, routing, deployment or production change; auth
  destinations reuse existing same-origin paths (`/sign-in`,
  `/wall/signup`, `/wall/profile`, `/community`). No new dependencies.
- Generated artifacts and `design-system.lock.json` are untouched
  (`npm run design-system:check` verifies 17 files).
- Visual impact: `/maps` and `/wills` now use the canonical Menubar/Footer
  styling and canonical navigation links; page content, layout shell and
  viewer behaviour are unchanged.
- Out of scope: editorial CSS (Phase 3+), changing the canonical design
  system or its pin, any auth/DNS/routing change, Maps/Wills content
  redesign, and other repositories' chrome.
