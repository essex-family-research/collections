# Testing

Collections uses the smallest practical test stack:

- `astro check` for Astro/TypeScript diagnostics.
- Node's built-in test runner for unit and integration tests.
- Playwright for smoke, targeted E2E, and visual evidence.
- `npm run build` for the production build.
- `cf deploy --prebuilt --dry-run` through `npm run bundle:validate` for the Cloudflare bundle.

## Commands

```bash
npm ci
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm run bundle:validate
npx playwright install chromium
npm run test:e2e
npm run openspec:validate
```

The CI classifier selects E2E tags from the actual diff. UI-only and API-only changes use targeted tags; mixed frontend/backend impact and unknown impact use the full relevant suite. Risk severity alone does not select unrelated database or full E2E tests. The build artifact is reused by E2E and bundle validation, so CI does not build the same commit twice unnecessarily.

A gate is reported as passed only when it actually ran and succeeded. Missing browsers, unavailable Cloudflare credentials, and unavailable production infrastructure are blockers, not passes.
