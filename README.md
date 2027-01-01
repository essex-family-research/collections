# Essex Family Search — Collections

Collections is the Astro application for searching Essex historical wills and maps. It uses Astro 7, the Cloudflare adapter, private R2 for original documents, and the shared platform services where applicable.

## Local development

```bash
npm ci
npm run dev
```

Useful commands:

```bash
npm run typecheck
npm run test:unit
npm run test:integration
npm run build
npm run bundle:validate
npm run test:e2e
npm run openspec:validate
npm audit --audit-level=high
```

Run `npx playwright install chromium` once before E2E tests. The production health endpoint is `/api/health` and returns a non-secret service, version, commit, and timestamp identity.

## Delivery architecture

The repository uses deterministic risk classification and adaptive quality gates. Every pull request runs the common CI workflow and the always-on `tests-passed` aggregator. Unknown scope fails closed to Critical. Muse orchestrates one PR per task, bounded self-healing (five rounds), and exact-head gated merge decisions.

Production deployment uses one Cloudflare Workers Builds connection from protected `main`; GitHub Actions PR CI never deploys Production. Post-deployment verification uses `/api/health`, and rollback is application-only and guarded against transient failures, newer successful deployments, database incompatibility, and loops.

Current repository API state reports Native Auto-Merge disabled (`allow_auto_merge=false`), no active rulesets, and branch protection not verified by the connected GitHub integration. The custom `workflow_run` merger remains until `CI / tests-passed` is protected and Native Auto-Merge is verified. Production deploy and health-check policy remains owned by Cloudflare Workers Builds; `PRODUCTION_URL` is still unset, so production verification remains fail-closed.

See [`docs/ci/overview.md`](docs/ci/overview.md) for the architecture, security boundaries, testing matrix, permissions, troubleshooting, and activation steps. New behavior, security, API, architecture, or CI policy changes require an OpenSpec change.
