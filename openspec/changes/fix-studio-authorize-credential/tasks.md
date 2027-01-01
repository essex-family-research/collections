# Tasks

- [x] 1.1 Require `STUDIO_SERVICE_CREDENTIAL` (string, length ≥ 16) before
  any fetch on both binding and URL paths; send header `x-internal-secret`
  on both; delete `x-essex-service-credential`; update the file header
  comment with header name and value parity with studio
  `INTERNAL_BINDING_SECRET`; verify by unit tests (header present, old
  header absent, missing/short credential rejects with zero fetch calls).
- [x] 1.2 Declare `STUDIO: bindings.worker({ worker:
  "editorial-studio-preview" })` in `cloudflare.config.ts` with the
  cutover comment, changing no other binding/flag; verify by diff review
  plus typecheck/bundle validation of the config.
- [x] 2.1 Add `tests/unit/admin-studio-authorizer.test.mjs` covering (a)
  binding path header/URL/method, (b) URL path header with stubbed global
  fetch restored in `finally`, (c) missing and short credential fail-closed
  with no fetch on both env shapes, (d) 403 → `{allowed:false,...}` and
  401/503 → throw; verify by `npm run test:unit`.
- [x] 2.2 Update the `docs/admin-api.md` `STUDIO` row (binding declared,
  credential always required, `x-internal-secret`, value parity, absent/short
  ⇒ 503 no write) and grep-removing any other in-repo
  `x-essex-service-credential` mention; verify by grep (only the negative
  test assertion remains).
- [x] 3.1 Add this OpenSpec change and run local gates: typecheck, unit
  tests, `openspec validate --all --strict`, build, bundle validate, and
  classify risk after commit; report only executed results.
- [ ] 3.2 Owner-authorized merge after exact-head automated checks pass
  (Critical floor: `cloudflare.config.ts`; never auto-enrolled). Coordinator pushes and opens
  the PR; this task does not push, merge, or deploy.
