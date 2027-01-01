# Design

## Context

The canonical Shared Design System v1.0.0 is pinned in
`src/generated/design-system/` (lock/manifest verified by
`scripts/check-design-system.mjs`). Its Astro adapter exports
`renderMenubar(model)`, `renderFooter(model)`, `menubarCss`, `footerCss`
and `menubarScript`. Static-page PR #14 establishes the thin-adapter pattern
for consumers. Collections pages `/maps` and `/wills` are SSR (Cloudflare
Worker) and embed a verified member hint (`verifyIdentitySignature`: only
`sub`, `role` and replay metadata, no display name/handle).

Canonical navigation config (`navigation.json`) contains the approved
Menubar/Footer links including `/maps/` and `/wills/`, and marks active
state only for `home`, `learning` and `mysteries`.

## Goals / Non-Goals

**Goals:** one shared Menubar/Footer/navigation implementation from the
pinned artifacts; no duplicate local markup/CSS/script; preserve guest and
member honesty, same-origin auth links, current/aria state, focus/Escape/
inert/mobile behaviour, Wills/Maps page content and shell geometry.

**Non-Goals:** editing generated artifacts or the lock; editorial CSS;
auth/DNS/routing changes; adding profile data not present in the signed
identity; redesigning Wills/Maps content; new dependencies.

## Decisions

### Thin consumer adapter (`src/lib/chrome.ts` + `Menubar.astro`)

`Menubar.astro` is a fragment rendering `renderCollectionsMenubar(...)`.
`chrome.ts` calls the generated `renderMenubar` with only consumer data:
the normalized pathname, guest/member session state, and same-origin auth
URLs reusing existing paths (`/sign-in?returnTo=%2Fmaps|%2Fwills`,
`/wall/signup`, `/wall/profile`, `/community`, Sign Out → `/community`).
Footer/CSS/script are re-exported from the generated adapter and mounted in
the pages (styles in `<head>`, behaviour inline after `.page-behind`, so the
canonical `.site-header + .page-behind` adjacent-sibling rule stays intact).
Unit parity tests compare output directly against the generated renderer.

### Honest member session without `sub`

The signed identity has no display name or handle and collections
deliberately never displays `sub`. The canonical model requires a non-empty
display label for authenticated sessions; collections passes the same
truthful status label the local menubar displayed, "Signed in", and uses
`data-session-state="authenticated"` so the canonical CSS shows the avatar
button and account menu (real destinations: Notifications → community,
Profile → profile, Sign Out → `/community`). Guest state stays the default
and carries no profile data. No session probe/fetch is added.

### Collection current state as attribute-only decoration

Because the canonical navigation model only supports
`home|learning|mysteries` active paths, `markCollectionCurrent` adds
`class="current" aria-current="true"` to the canonical Collections trigger
and `aria-current="page"` to the matching canonical big link on `/maps` and
`/wills` (trailing slash normalized). It never replaces markup; a future
canonical release can add collection active paths and this decoration can
be removed. Recorded as a follow-up owner/canonical decision.

### Shell integration CSS (`src/styles/shell.css`)

Keeps only what the canonical stylesheet expects a host to supply or what
preserves collections geometry: the 1280/22/16 `.page-shell` and breadcrumb
styles, fixed-bar offset on `.site-header + .page-behind` (breadcrumb sits
above `<main>`, so canonical `main` top padding is neutralised with higher
specificity), border-box sizing for header/footer on pages without a global
reset, `html:has(body.menu-open)/body.menu-open` horizontal clipping for
the scale(1.04) page blur, short-viewport mega scroll, and reduced-motion
transitions. Local bar/panel/footer appearance is not duplicated.

### Footer and logo assets

`renderFooter` replaces the local Wills `.w-footer` and is added to Maps at
the end of `.page-behind`. The canonical public logo assets
(`wood-logo-288.webp`, `wood-logo-144.webp`, `logo-wood.svg`) are added to
`public/collections/` because the canonical markup references them, and the
thin `chrome.ts` adapter rewrites those asset attributes to the same-domain
`/collections/` namespace (`namespaceCollectionAssets`) so www routing never
depends on root paths; no dependency is added and generated artifacts stay
byte-identical.
