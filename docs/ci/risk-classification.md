# Change impact and test selection

`classify-risk.mjs` reads the complete base-to-head Git diff. It retains both rename paths and deleted paths, then derives the gate matrix deterministically from path and changed-content impact. PR titles, labels, and AI reviewer opinions cannot reduce test scope. Unmatched files and empty diffs fail closed to the full relevant suite.

## Matrix

| Change | Required validation |
|---|---|
| Documentation only | No application build or application tests |
| CSS or styling only | Install, build, targeted visual/UI smoke; no database integration |
| Frontend logic | TypeScript, affected unit tests, targeted E2E, build |
| Shared UI components | Frontend checks plus visual/UI checks and affected consumer tests |
| Backend/API | TypeScript, unit, integration, affected E2E, build and bundle checks |
| Database query/schema | Database and integration checks plus affected application tests |
| Authentication/authorization | Security, database/integration when affected, and affected E2E |
| Dependency/lockfile | Install and lockfile integrity, security audit, affected tests and build |
| CI/CD policy | Policy integrity and security scan, plus regression tests affected by the changed policy |
| Unknown/ambiguous | Full relevant automated suite; a required unavailable environment blocks |

`NOT REQUIRED` jobs do not block. A required job that fails, is cancelled, is unexpectedly skipped, or lacks its required configuration cannot pass. The aggregator reclassifies the raw `diffFiles` from the matrix and blocks if selected gates do not match the deterministic expected matrix.

## Database coverage

Database unit tests use mocks and fixtures. The database integration test uses `@neondatabase/serverless` over Neon HTTP and checks database-specific views and grants; generic PostgreSQL containers are not assumed to replace this transport. Backend/database changes require a disposable non-production environment. If it is missing, report the test as blocked. Never use Production credentials or data.

## Targeted E2E

The classifier selects `@home` for UI-only changes and `@health` for API-only changes. Mixed frontend/backend changes expand to the full relevant E2E suite. CSS changes additionally select `@visual` checks. Risk labels alone do not expand test scope; unknown impact does.

## CLI

```bash
node scripts/ci/classify-risk.mjs --base origin/main --head HEAD --out risk.json
node scripts/ci/classify-risk.mjs --fixture tests/fixtures/diff/css-only.json
node scripts/ci/classify-risk.mjs --fixture tests/fixtures/diff/css-only.json --all-gates
```

`--all-gates` is used for scheduled full CI. A classifier error, invalid matrix, or selection that does not match the raw diff blocks `CI / tests-passed`.
