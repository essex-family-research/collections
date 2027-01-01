# Tasks

- [x] 1.1 Add `src/lib/chrome.ts` thin adapter delegating to the pinned
  generated Astro adapter (renderMenubar/renderFooter/CSS/script), with
  same-origin auth destinations and honest guest/member mapping; reduce
  `src/components/Menubar.astro` to a fragment adapter; verify by unit test
  parity against generated `renderMenubar`/`renderFooter` and typecheck.
- [x] 1.2 Retire local Menubar/menubar CSS/Wills footer duplication
  (`src/styles/menubar.css`, local nav markup/script, `.w-footer`); add
  `src/styles/shell.css` with only shell/breadcrumb + host integration
  rules; verify by unit test asserting retired files/selectors are gone and
  `design-system:check` still verifies 17 files.
- [x] 1.3 Mount canonical `tokens.css`, `menubarCss`, `footerCss`, Footer and
  `menubarScript` in `/maps` and `/wills` (styles in head, header directly
  followed by `.page-behind`); verify by build and rendered HTML/style
  ordering inspection.
- [x] 1.4 Add canonical public logo assets under `public/collections/`
  (`wood-logo-288.webp`, `wood-logo-144.webp`, `logo-wood.svg`) and rewrite
  their rendered URLs to `/collections/*` in `chrome.ts`; verify by unit
  asset check and E2E logo `naturalWidth > 0`.
- [x] 2.1 Update `tests/e2e/menubar.spec.ts` intentionally for canonical
  markup/links/mobile panel and add canonical-adoption assertions
  (single header/footer, canonical nav/footer links, live generated CSS);
  verify by full `playwright test` against the built preview.
- [x] 2.2 Add `tests/unit/chrome-adoption.test.mjs` covering canonical
  renderer parity, collection current state/trailing slash, member
  honesty (no fabricated name/`sub`), canonical footer/assets, and
  single-mount page wiring; verify by `npm run test:unit`.
- [x] 2.3 Update `AGENTS.md` and `docs/design-system-pin.md` and add this
  OpenSpec change; leave policy-protected `openspec/config.yaml` unchanged
  so `npm run ci:policy` stays in `match` state; verify by review,
  `npm run openspec:validate` and `npm run ci:policy`.
- [x] 3.1 Run local gates and report executed results:
  `design-system:check`, `typecheck`, `test:unit`, `build`, full Playwright
  E2E, `openspec:validate`.
- [ ] 4.1 Independent QA on the exact final PR head SHA and owner review/
  merge; do not self-approve, merge, or deploy.
- [ ] 4.2 Owner/canonical follow-up decision: extend the canonical
  navigation model with collection active paths so the consumer
  current-state decoration can be removed.
