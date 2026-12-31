# Spec Delta

## Purpose

Assign every source change a deterministic risk level and a required quality
gate set based on the actual diff, so verification effort matches real blast
radius and unknown changes fail closed to the Full CI Suite.

## ADDED Requirements

### Requirement: Classify from actual diff content
The classifier SHALL determine risk from the git diff (added, modified,
deleted, and renamed files plus their content, affected scope, and
server/client, security, database, authentication, deployment, and OpenSpec
impact). It MUST NOT rely only on line count, commit messages, PR labels, or
agent claims. For renames and copies the OLD path SHALL also be classified,
so moving a Critical file away cannot lower risk.

#### Scenario: Single-line authorization change is Critical
- **WHEN** a change modifies one line of authorization logic
- **THEN** the classifier assigns Critical risk

#### Scenario: Renaming a Critical file away stays Critical
- **WHEN** a change renames `.github/workflows/ci.yml` (or `cloudflare.config.ts`) to a non-critical path such as `docs/`
- **THEN** the classifier classifies both the old and the new path and assigns Critical risk with the independent QA gate

#### Scenario: CSS-only change is Low risk
- **WHEN** a change only modifies presentation CSS such as color, typography, spacing, borders, or button styling with no logic impact
- **THEN** the classifier assigns Low risk

#### Scenario: Unknown scope defaults to Full CI Suite
- **WHEN** the classifier cannot confidently determine the impact of the changed files
- **THEN** it selects the Full CI Suite as the default test matrix

### Requirement: Diff content must not spoof file paths
The classifier SHALL parse `---`/`+++` file headers only before the first
hunk header (`@@`). Hunk content that resembles a file header — an added
line whose content starts with `++`, or a removed line whose content starts
with `--` — MUST NOT overwrite the parsed path; the `diff --git` header
remains the fallback for diffs without `---`/`+++` headers.

#### Scenario: Added content `++ b/...` cannot re-label an auth edit as docs
- **WHEN** a change to `src/pages/api/auth.ts` contains an added line whose content is `++ b/docs/notes.md` (rendered as `+++ b/docs/notes.md`)
- **THEN** the classifier keeps the real path and still assigns High risk without an independent QA gate

#### Scenario: Removed content `-- a/...` cannot re-label a deleted auth file
- **WHEN** a deletion of `src/pages/api/auth.ts` contains a removed line whose content is `-- a/docs/notes.md` (rendered as `--- a/docs/notes.md`)
- **THEN** the classifier keeps the deleted path and still assigns High risk without an independent QA gate

### Requirement: Deterministic rules are a floor for AI review
Deterministic rules SHALL establish the minimum risk level. An AI or reviewer
assessment MAY raise the level, but MUST NOT lower a level required by the
deterministic rules.

#### Scenario: AI cannot lower Critical risk
- **WHEN** deterministic rules classify a change as Critical and an AI review suggests Low
- **THEN** the final level remains Critical

#### Scenario: AI may escalate risk
- **WHEN** deterministic rules classify a change as Low and an AI review identifies a security implication
- **THEN** the final level is raised to Medium or higher

### Requirement: Classify delivery-policy changes as Critical
Changes to CI/CD workflows, the risk classifier, the quality gate aggregator,
branch protection, repository rulesets, deployment permissions, secrets
handling, Production infrastructure, destructive migrations, security
policies, auto-merge, or rollback mechanisms SHALL be classified Critical.

#### Scenario: Workflow policy edit is Critical
- **WHEN** a Pull Request modifies `.github/workflows/ci.yml` or the classifier script
- **THEN** the classifier assigns Critical risk

#### Scenario: Merge mechanism edit is Critical
- **WHEN** a Pull Request modifies the merge or rollback mechanism
- **THEN** the classifier assigns Critical risk

### Requirement: Classify Medium risk behavior changes
Client-side logic and interactive UI changes that affect user behavior SHALL
be classified at least Medium: components with logic, client TypeScript or
JavaScript interactions, search, filters, pagination, dialogs, dropdowns, PDF
viewer interactions, map viewer interactions, and similar frontend behavior.

#### Scenario: Search interaction change is Medium
- **WHEN** a change alters search filtering or pagination behavior in a client component
- **THEN** the classifier assigns at least Medium risk

#### Scenario: PDF viewer interaction change is Medium
- **WHEN** a change alters PDF viewer interaction logic
- **THEN** the classifier assigns at least Medium risk

### Requirement: Classify High risk system changes
Changes touching API routes, server-side logic, database queries, Neon, R2,
Better Auth, authorization, file access or downloads, content ingestion,
dependencies, `package.json`, `package-lock.json`, Astro configuration,
Cloudflare configuration, or broad-impact scope SHALL be classified at least
High.

#### Scenario: API route change is High
- **WHEN** a change modifies a file under `src/pages/api/`
- **THEN** the classifier assigns at least High risk

#### Scenario: Dependency change is High
- **WHEN** a change modifies `package.json` or `package-lock.json`
- **THEN** the classifier assigns at least High risk

### Requirement: Classify Low risk presentation-only changes
Presentation-only changes SHALL be classified Low only when they contain no
authorization, server-side, dependency, API, database, or deployment change.
Eligible examples include CSS, color, typography, spacing, icons, borders,
border radius, button styling, responsive layout, purely presentational
components, and display-content changes with no logic impact.

#### Scenario: Presentation-only component is Low
- **WHEN** a change only adjusts styling in a presentational component with no script or server logic
- **THEN** the classifier assigns Low risk

#### Scenario: Styling with authorization logic is not Low
- **WHEN** a change includes both CSS edits and an authorization check change
- **THEN** the classifier assigns the higher risk required by the authorization change

### Requirement: Classify independently in CI
GitHub Actions SHALL recompute the risk level and test matrix from the Pull
Request git diff. It MUST NOT trust a label, report, or matrix supplied by a
coding agent.

#### Scenario: Agent-supplied low label is ignored
- **WHEN** a Pull Request carries a Low risk label or description but its diff touches an API route
- **THEN** CI classifies it High and runs the High risk gates

### Requirement: Classifier output is structured and fail-closed
The classifier SHALL emit a machine-readable result containing risk level,
matched reasons, changed files, and required quality gates. A classifier
execution error or malformed output MUST block merge through the quality gate.

#### Scenario: Classifier crash blocks merge
- **WHEN** the classifier exits with an error or produces invalid output
- **THEN** the `quality-gate` status is not successful and the Pull Request cannot merge
