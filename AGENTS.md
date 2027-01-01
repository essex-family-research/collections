## Engineering Standards and Shared Design System pin

- Canonical Engineering Standards **v1.0.0** and Shared Design System
  **v1.0.0** are pinned in [`docs/design-system-pin.md`](docs/design-system-pin.md),
  with generated artifacts under `src/generated/design-system/`,
  `design-system.lock.json` and `scripts/check-design-system.mjs`.
- Run `npm run design-system:check` before pushing. CI also verifies the pin
  against the official release manifest. Never edit generated artifacts or the
  lock by hand; update through the canonical `essexfr-design-system` export
  process in a separate PR.
- Phase 1 added the design-system pin/check. Phase 2 adopts the shared
  Menubar/Footer and canonical navigation on `/maps` and `/wills` via the
  thin consumer adapter (`src/lib/chrome.ts` + `src/components/Menubar.astro`);
  editorial CSS remains Phase 3+ until owner-approved. Do not reintroduce
  local Menubar/Footer markup, CSS, navigation or behaviour.

## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/guides/components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)

## Autonomous CI/CD rules

CI classifies the complete PR diff deterministically and selects relevant automated tests. The matrix and job conditions live in `scripts/ci/risk-engine.mjs` and `.github/workflows/ci.yml`; the stable result is `CI / tests-passed`.

- CSS-only changes run install/build and targeted visual checks; they do not run database integration tests. Documentation-only changes do not run application tests or builds.
- Frontend and backend changes run affected checks. Database tests run only for database or backend changes that need them. Unknown scope and CI policy changes expand to the full suite.
- `PASS` means a test ran successfully. `NOT REQUIRED` means the diff has no affected test. A required test that fails, is cancelled, is unexpectedly skipped, or lacks its required environment blocks the check.
- Independent QA is not a required merge gate. PR descriptions need no QA attestation.
- Keep one PR per task. Never push directly to `main`, force-push, or bypass branch protection. Repair failed checks on the existing PR branch.
- Keep immutable action pins and least-privilege permissions. Do not use `pull_request_target` to execute PR code, production credentials in PR workflows, or CI jobs to deploy production.
- Delivery-policy and branch-protection edits require owner authorization and automated security/policy validation. Ordinary application changes do not require another human or AI approval gate.
- Keep Cloudflare Workers Builds as the production deploy path. Preserve production health verification and rollback guards; never claim deployment from CI success alone.
- Record progress with `scripts/ci/task-ledger.mjs` (`.muse/task-ledger.json`, gitignored). Never store secrets in the ledger.

### Security boundaries

- Never commit secrets or print them in logs. Never use Production credentials in
  Pull Request workflows. Never use `pull_request_target` for untrusted PR code.
- Delivery-policy and branch-protection changes are Critical and require owner authorization.
- Do not auto-merge Critical delivery-policy changes. Do not rotate or create credentials,
  create paid resources, delete historical documents, run destructive database migrations,
  or change document access permissions without explicit owner approval.
- Do not modify `static-pages`, `platform`, or `studio` from this repository.

### OpenSpec usage

- New features, behavior changes, API contracts, database schema, authentication, security,
  or architecture changes require an OpenSpec change with proposal, specs, design, and tasks.
- Small frontend-only edits that do not change behavior or any specified requirement do not
  require a new OpenSpec change.
- Validate with `openspec validate --all --strict` before opening a Pull Request.

### Deployment and verification

- Production deployment is handled only by Cloudflare Workers Builds after merge to `main`;
  GitHub Actions must not deploy Production.
- Deployment verification uses `scripts/ci/verify-production.mjs` against `/api/health`
  (non-destructive, bounded retries). Do not claim completion from green CI alone.
- Rollback uses `scripts/ci/rollback.mjs` only when its safety guards pass. Never roll back
  for a transient error, over a newer successful deployment, or over an incompatible
  database schema. Application rollback is separate from database/content recovery.
  `--execute` additionally requires verified target evidence (stable version present in
  the deployments list, active deployment = failed ref) and, after a successful POST with
  `PRODUCTION_URL` set, a passing bounded `/api/health` commit check — verification failure
  exits 1 and must NEVER be retried by running rollback again (loop guard). Testing the
  `--execute` path against a non-production Worker requires `ROLLBACK_TEST_MODE=true` and a
  worker name containing `rollback-test`; never point `--execute` at `collections` without an
  owner-approved incident. Never run `--execute` from an agent proactively — dry-run only.
