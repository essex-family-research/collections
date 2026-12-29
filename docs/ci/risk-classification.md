# Risk Classification

Deterministic, content-aware mapping from a git diff to a risk level and a
required quality-gate set. Source of truth: `scripts/ci/risk-engine.mjs`
(pure rules, no dependencies) and `scripts/ci/classify-risk.mjs` (git I/O,
fail-closed CLI). The `gates` object in the classifier output is the single
source of truth for CI job conditions and aggregation.

## Principles

- Deterministic rules are a **floor**. An AI/reviewer assessment may raise the
  level (`--ai-level`), never lower it — the engine clamps with `max()`.
- Classification comes from the actual diff: added/modified/deleted/renamed
  files plus their changed lines, affected scope, and server/client, security,
  database, authentication, and deployment impact — never line counts, commit
  messages, labels, or agent claims. **Renames and copies classify BOTH
  paths**: the old path (`rename from`/`copy from`, or the `---` header) is
  routed through the same path rules as the new one, so moving a Critical file
  *away* (e.g. `.github/workflows/ci.yml` or `cloudflare.config.ts` into
  `docs/`) still classifies Critical + independent QA.
- **Diff content cannot spoof paths**: `---`/`+++` file headers are read only
  *before* the first `@@` hunk, so a changed line whose content merely looks
  like a header (an added `++ b/docs/notes.md` renders as `+++ b/…`, a removed
  `-- a/docs/notes.md` renders as `--- a/…`) never overwrites the real file
  path — an auth-route edit disguised as a docs edit stays High + independent
  QA.
- **Unknown scope fails closed**: any file matching no path rule (new
  extension, binary, unexpected directory) forces Critical + the Full CI
  Suite. An empty diff also fails closed to Critical.
- CI recomputes classification independently from the PR diff; labels or
  matrices supplied by a coding agent are ignored.
- A classifier error or malformed output exits non-zero, which blocks merge
  through `quality-gate` (Blocked).

## Path rules (minimum level per file; max across files)

| Level | Path patterns |
|---|---|
| Critical | `.github/**` (workflows, CI config), `scripts/ci/**`, `openspec/config.yaml`, `cloudflare.config.*`, `astro.config.*`, `wrangler*`, secret/credential files (`.env*`, `*.pem`, `*.key`, private keys), migration SQL (`*.sql`, `migrations/**`) |
| High | `src/pages/api/**`, `src/middleware.*`, `src/lib/**`, `src/auth/**`, `src/db/**`, `package.json`, `package-lock.json`, `tsconfig*.json`, `playwright.config.*`, eslint/vite configs, `.nvmrc`, `.npmrc` |
| Medium | `src/components/**`, `src/layouts/**`, `src/scripts/**`, other `src/**` code (`*.ts/js/tsx/jsx/mjs/cjs/astro`), `tests/**`, `openspec/**` (except `config.yaml`) |
| Low | `*.css/scss/sass/less`, `docs/**`, `*.md/mdx/txt`, `public/**`, `.vscode/**`, `.gitignore`, images/fonts |
| Critical (fallback) | anything that matches **no** rule |

## Content signatures (code files only)

Applied to `.ts/.tsx/.js/.jsx/.mjs/.cjs/.astro/.vue/.svelte/.html` changed
lines (added **and** removed), never to markdown/json/yaml — so documentation
wording cannot inflate risk and `package.json` stays at its path level.

- **Critical content**: authorization/permission checks (`authorization`,
  `isAuthorized`, `canAccess`, `canDownload`, `hasPermission`), delivery policy
  (`branch protection`, `auto-merge`, `rulesets`, `required checks`,
  `force-push`, `rollback`, `merge-pr`, `quality-gate`, `policy-manifest`),
  secret-shaped identifiers (`process.env.*SECRET/TOKEN/KEY/CREDENTIAL`,
  `API_KEY`, `PRIVATE_KEY`, `secrets?`).
- **High content**: Better Auth/Neon/R2/Postgres references, SQL statements
  (`SELECT..FROM`, `INSERT..INTO`, `UPDATE..SET`, `DELETE..FROM`),
  `getSession`, `verifyToken`, `Bearer`, signed URLs, presign, ingestion,
  `export const prerender`.
- **Logic content** (disqualifies presentation-only Low): `<script`, `is:`,
  `client:`, `import `, `function`, `=>`, `fetch(`, `Astro.`, `prerender`,
  `on*=`, plus all critical/high content.

A **single-line** authorization change is therefore Critical even when the
file path is a component. A change mixing CSS and authorization is never Low
(the max wins).

## Presentation-only downgrade (Low)

A changed file is classified Low only when **all** of these hold:

1. extension is markup/styles (`.css/.scss/.sass/less/.html/.astro/.svg`);
2. no changed line matches any critical/high/logic content signature;
3. its path level is at most Medium (a workflow/API/package file can never be
   downgraded);
4. it is a modification — deleting a non-CSS file or adding a new
   script-bearing page keeps at least its path level.

Example: editing only `.hero-title { color: ... }` inside `index.astro` →
**Low**; the same file gaining a `<script>` or `Astro.` line → **Medium**;
adding an authorization line → **Critical**.

## Risk-to-gate matrix

14 gate keys: `install, dependencyIntegrity, securityAudit, typecheck,
unitTests, openspecValidation, build, bundleValidation, e2e, visualQa,
integrationTests, securityReview, independentQa, rollbackReadiness`.

| Gate | Low | Medium | High | Critical |
|---|---|---|---|---|
| install | ✓ | ✓ | ✓ | ✓ |
| dependencyIntegrity | – | – | ✓ | ✓ |
| securityAudit | – | – | ✓ | ✓ |
| typecheck | if UI touched | ✓ | ✓ | ✓ |
| unitTests | – | targeted | ✓ | ✓ |
| openspecValidation | if openspec touched | if openspec touched | ✓ | ✓ |
| build | ✓ | ✓ | ✓ | ✓ |
| bundleValidation | – | – | ✓ | ✓ |
| e2e | targeted | targeted | ✓ (full) | ✓ (full) |
| visualQa | if UI touched | if UI touched | if UI touched | ✓ |
| integrationTests | – | – | ✓ | ✓ |
| securityReview | – | – | – | ✓ |
| independentQa | – | – | ✓ | ✓ |
| rollbackReadiness | – | – | – | ✓ |

**Mandatory floors** (`MANDATORY_GATES`): Low = install/build/e2e; Medium =
install/typecheck/unitTests/build/e2e; High = all of the Medium matrix plus
dependencyIntegrity, securityAudit, openspecValidation, bundleValidation,
integrationTests, independentQa; Critical = all 14 gates. The aggregator
rejects any classification whose `gates` object omits a mandatory gate for its
level (matrix tampering guard).

Conditional gates may only add gates beyond the floor, never remove them.

## Targeted E2E selection

The classifier emits `scopes.e2e` (`targeted` for Low/Medium, `full` for
High/Critical) and `scopes.e2eGrep`:

- UI-only change → `--grep @home`
- API-only change → `--grep @health`
- docs/config-only change → `--grep @smoke`
- mixed UI+API, or High/Critical → full suite (no grep)
- authentication/authorization changes are always High/Critical, therefore the
  full suite exercises every access flow

Playwright tags live next to the tests (`@smoke @home @health @visual`), so
affected pages/features/journeys are selectable per test.

## CLI

```bash
node scripts/ci/classify-risk.mjs --base origin/main --head HEAD --out risk.json
node scripts/ci/classify-risk.mjs --fixture tests/fixtures/diff/css-only.json
node scripts/ci/classify-risk.mjs --base origin/main --head HEAD --github-output
node scripts/ci/classify-risk.mjs --base origin/main --head HEAD --ai-level high
node scripts/ci/classify-risk.mjs --fixture tests/fixtures/diff/css-only.json --all-gates
```

- Exit `0`: classification produced (JSON on stdout, optionally `--out` and
  `$GITHUB_OUTPUT` keys `risk_level`, `gate_<key>`, `e2e_grep`, ...).
- Exit `1`: any error (bad refs, bad args, invalid `--ai-level`, malformed
  fixture) — fail closed; `quality-gate` reports **Blocked**.

`--fixture` runs the same code path against a recorded diff (used by unit
tests), so classification behavior is testable without mutating git state.

## Worked examples (verified by unit tests)

| Change | Fixture | Result |
|---|---|---|
| CSS/typography inside `index.astro` | `css-only.json` | Low; no security audit/unit tests |
| search filter logic in a component | `component-logic.json` | Medium; typecheck + targeted unit tests |
| `src/pages/api/documents.ts` | `api-route.json` | High; Full-minus-review suite incl. independent QA |
| `package.json` bump | `dependency-change.json` | High; dependency integrity + security audit |
| `.github/workflows/ci.yml` | `workflow-edit.json` | Critical; all 14 gates |
| one authorization line in a component | `single-line-auth.json` | Critical |
| CSS + authorization together | `css-plus-auth.json` | Critical (never Low) |
| unknown/binary path | `unknown-path.json` | Critical (fail closed) |
| empty diff | `empty.json` | Critical (fail closed) |
