# Spec Delta

## Purpose

Collections `/maps` and `/wills` render the pinned Shared Design System
Menubar, Footer and canonical navigation config through a thin consumer
adapter, without duplicate local chrome.

## ADDED Requirements

### Requirement: Canonical chrome rendered from pinned artifacts

The collections `/maps` and `/wills` pages SHALL render exactly one shared
Menubar and one shared Footer from the pinned
`src/generated/design-system/` Astro adapter, SHALL mount the generated
`menubar.css`, `footer.css`, `tokens.css` and `menubar-behaviour` script,
and SHALL NOT ship local Menubar/Footer markup, navigation arrays, bar CSS
or dropdown behaviour.

#### Scenario: Shared chrome on both collection pages

- **WHEN** `/maps` or `/wills` is rendered
- **THEN** the document contains one `<header class="site-header" id="top">`
  and one `<footer class="efr-footer">` produced by the generated renderers,
  no `#ef-top` / `.w-footer` legacy chrome, and the generated CSS and
  behaviour are present

#### Scenario: Generated pin untouched

- **WHEN** `npm run design-system:check` runs on the change
- **THEN** all pinned generated artifacts and `design-system.lock.json`
  verify byte-for-byte with no manual edits

### Requirement: Canonical navigation configuration and links

The Menubar and Footer SHALL use the canonical navigation config, including
the primary items Home, Collections (mega), Learning, Mysteries (mega) and
Community, the canonical Collections/Mysteries mega links, and the Footer
Explore/About/Sources columns, with `/maps/` and `/wills/` as the collection
targets; the canonical logo assets SHALL be publicly served.

#### Scenario: Collections mega links

- **WHEN** the Collections mega or Footer is inspected
- **THEN** it contains the canonical `/maps/` and `/wills/` links (plus the
  configured external links) and the brand logo `/collections/wood-logo-288.webp`
  renders

### Requirement: Honest guest and member state

The Menubar SHALL render the guest state by default with same-origin
`/sign-in?returnTo=%2Fmaps|%2Fwills` and `/wall/signup` links, and SHALL
render the authenticated state from the verified member hint with the
avatar button/account menu, same-origin profile/community destinations and
Sign Out navigating to `/community`. It SHALL NOT fabricate a member name,
probe a session endpoint, or display the opaque identity subject.

#### Scenario: Guest

- **WHEN** no valid identity hint is present
- **THEN** the bar shows Sign in and Create account with the collection
  return path, the avatar button is hidden, and no profile data is rendered

#### Scenario: Member

- **WHEN** a valid identity hint is present
- **THEN** the bar state is authenticated with the truthful "Signed in"
  label, the avatar/account menu is shown, and `sub` is never rendered

### Requirement: Collection current state and accessible interaction

On `/maps` and `/wills` the Collections trigger SHALL be marked current
(`class="current"`, `aria-current`) and the matching mega big link SHALL
carry `aria-current="page"`. Panels SHALL start inert, close on Escape with
focus returned to the trigger and on outside click, and the mobile panel
SHALL preserve stacked links, auth actions, page-behind blur and no
horizontal overflow.

#### Scenario: Current state

- **WHEN** `/maps` is rendered
- **THEN** the Collections trigger is current and the Maps big link has
  `aria-current="page"` (and Wills is not marked); `/wills` mirrors this

#### Scenario: Mobile and keyboard dismissal

- **WHEN** the burger or a desktop trigger opens a panel and Escape is
  pressed
- **THEN** the panel closes, `aria-expanded` resets, `inert` is restored,
  body `menu-open` is removed, focus returns to the trigger, and no
  horizontal overflow remains
