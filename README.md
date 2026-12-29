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

The repository uses deterministic risk classification and adaptive quality gates. Every pull request runs the common CI workflow and the always-on `quality-gate` aggregator. Unknown scope fails closed to Critical. Muse orchestrates one PR per task, bounded self-healing (five rounds), and exact-head gated merge decisions.

Production deployment uses one Cloudflare Workers Builds connection from protected `main`; GitHub Actions PR CI never deploys Production. Post-deployment verification uses `/api/health`, and rollback is application-only and guarded against transient failures, newer successful deployments, database incompatibility, and loops.

Current limitations are documented honestly: native GitHub Auto-Merge stays disabled (`allow_auto_merge=false`) while rulesets and the `quality-gate` required check are server-enforced on `main` — automatic merging instead runs through the repository's own `workflow_run` auto-merge, live-proven on PR #6 (QA-bot exact-SHA approval → squash merge by `github-actions[bot]`, no human merge click; `docs/ci/auto-merge-proof.md`); a PR-body independent-QA attestation is untrusted — High/Critical PRs require a real approval from a `TRUSTED_QA_REVIEWERS` identity on the exact head SHA; Cloudflare Workers Builds deploys every merge and each deploy is verified live (`/api/health` reports the deployed hex SHA or fails closed to `unknown`, homepage 200), but the repository variable `PRODUCTION_URL` is still unset (pending owner — the App gets HTTP 403 `Resource not accessible by integration` on repository variables) so the `production-verify` workflow stays fail-closed inactive until it is set. These are blockers, not silently bypassed controls.

See [`docs/ci/overview.md`](docs/ci/overview.md) for the architecture, security boundaries, testing matrix, permissions, troubleshooting, and activation steps. New behavior, security, API, architecture, or CI policy changes require an OpenSpec change.
