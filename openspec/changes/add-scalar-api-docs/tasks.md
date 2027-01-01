# Tasks

- [x] 1.1 Inventory real routes/auth from code; verify by route enumeration
  matching the anti-drift test's derived operation list.
- [x] 1.2 Write OpenAPI 3.1 document for real endpoints only (no secrets,
  storage keys or credential examples); verify by anti-drift + banned-string
  unit tests.
- [x] 1.3 Install pinned `@scalar/api-reference`, record version/licence/
  bundle size in `docs/api-docs.md`; verify from installed `package.json`
  and build output.
- [x] 2.1 Implement Admin-only gate reusing assertion verification + studio
  authorize (ADMIN + human + non-service), fail-closed 401/403/503,
  no-store/noindex; verify by synthetic-assertion unit tests for page gate
  and spec endpoint (guest, member ticket, EDITOR, Muse, service, Admin,
  authorize/nonce down, unconfigured secret).
- [x] 2.2 Serve Scalar page at `/api/docs` (spec embedded for authorized
  Admin only, no CDN/proxy, persistAuth/telemetry off, same-origin CSP) and
  spec at `/api/docs/openapi.json` (never a static asset); verify guest
  preview probe returns 401 with no spec/bundle reference in the body.
- [x] 3.1 Run local gates: typecheck, unit tests, OpenSpec validate, build,
  bundle validate, classify-risk; report only executed results.
- [ ] 3.2 Historical: independent QA attestation was superseded by the
  automated exact-head `CI / tests-passed` check in `smart-change-aware-ci`.
- [ ] 3.3 Historical owner merge step; ordinary PR merge eligibility now comes
  from required checks and Native Auto-Merge. Production switches stay OFF.
  Follow-up (separate change): platform/studio `DOCS_READ` action and
  a docs assertion minting flow for try-it ergonomics.
