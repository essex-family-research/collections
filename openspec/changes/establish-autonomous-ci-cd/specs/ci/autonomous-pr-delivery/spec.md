# Spec Delta

## Purpose

Let an automated agent take a task through one Pull Request, repair failing CI
within bounded rounds, and merge only when every required quality gate passed
for the exact up-to-date merge candidate.

## ADDED Requirements

### Requirement: Open one Pull Request per task
After local quality gates pass, the system SHALL commit to a feature branch,
push it, open one Pull Request, describe the change, report risk, list gates
run, attach evidence when available, and enable auto-merge when the platform
supports it.

#### Scenario: Task produces one PR
- **WHEN** local gates pass for a task
- **THEN** one Pull Request is created with risk level, gate results, and test evidence

#### Scenario: PR description reports risk and gates
- **WHEN** the Pull Request is opened
- **THEN** its description states the classified risk and which quality gates ran

### Requirement: Repair failures on the same Pull Request
If CI fails, the system MUST NOT close and recreate the Pull Request. It SHALL
fix the cause and push a new commit to the existing Pull Request branch.

#### Scenario: CI failure keeps the same PR
- **WHEN** required checks fail on an open Pull Request
- **THEN** the fix is committed to that Pull Request branch and CI reruns on it

### Requirement: Self-healing workflow
On CI failure the system SHALL identify the failing workflow, job, and step,
collect logs and artifacts, analyze root cause, classify it as code/test/
infrastructure/flaky, reproduce locally when possible, fix the root cause,
rerun related gates, commit, push, and continue monitoring.

#### Scenario: Code defect is fixed at root cause
- **WHEN** a required job fails due to a code defect
- **THEN** the defect is reproduced locally, fixed, verified with the related gate, and pushed

#### Scenario: Infrastructure failure is distinguished
- **WHEN** a failure is caused by infrastructure or a flaky test
- **THEN** the system classifies it as such and retries only with supporting evidence

### Requirement: Self-healing safety constraints
Self-healing MUST NOT delete assertions or tests to hide regressions, lower
security, disable workflows or quality gates, lower the risk level, or blindly
rerun to mask a real failure.

#### Scenario: Cannot weaken tests to pass
- **WHEN** fixing CI would require deleting an assertion or disabling a security check
- **THEN** the system treats the failure as a blocker instead of weakening the check

#### Scenario: No blind retry of a real failure
- **WHEN** a required check fails due to a real defect without infrastructure evidence
- **THEN** the system does not merely rerun the workflow to make it green

### Requirement: Bound self-healing rounds
Self-healing SHALL be limited to a default of five rounds per task. On
exceeding the limit the system MUST stop, record root cause, report a blocker,
leave the Pull Request unmerged, and propose next steps.

#### Scenario: Sixth failure stops the loop
- **WHEN** five self-healing rounds fail to get required checks green
- **THEN** the loop stops, the PR remains unmerged, and a blocker report is produced

### Requirement: Merge only the verified commit under protection
Merge SHALL require no direct pushes to main, no force-push, no admin bypass,
no bypassing required checks, no conflicts, all required checks completed and
successful on the exact commit, and an up-to-date merge candidate. Normal
changes that satisfy all gates MUST NOT require human review or manual merge.

#### Scenario: Normal verified change merges without human review
- **WHEN** a normal change passes all required checks and is up to date with main
- **THEN** it is merged automatically without human approval

#### Scenario: New untested commit blocks merge
- **WHEN** the Pull Request head has commits whose required checks have not passed
- **THEN** merge is refused

#### Scenario: Conflict blocks merge
- **WHEN** the Pull Request has unresolved conflicts with main
- **THEN** merge is refused

### Requirement: Handle platform auto-merge unavailability safely
If GitHub Auto-Merge is unavailable, the system MAY merge through the GitHub
CLI or API after independently verifying all required checks. If an independent
control that prevents an agent from bypassing protections cannot be
established, the system MUST report a blocker instead of operating an unsafe
auto-merge.

#### Scenario: Plan lacks auto-merge
- **WHEN** the repository plan does not allow GitHub Auto-Merge
- **THEN** merge is attempted through an API path only after required checks are verified, and the missing server-side protection is reported as a blocker

### Requirement: Check-suite auto-merge executes default-branch code only
Because native GitHub Auto-Merge is disabled, automatic merge SHALL run only
through a workflow triggered by completed check suites. That workflow SHALL
execute from the default branch, check out the default branch with persisted
credentials disabled, and never execute pull-request code; merge SHALL be a
squash merge of the exact verified head SHA.

#### Scenario: Merge workflow never executes PR code
- **WHEN** the auto-merge workflow runs for a completed check suite
- **THEN** it checks out the default branch and reads PR, check-run, and review state via the GitHub API without executing code from the pull request

### Requirement: Auto-merge requires a trusted exact-green head
Before merging, the check-suite workflow SHALL re-verify from the GitHub API:
PR open, non-draft, base `main`, head repository identical to the repository,
author in a trusted-author allowlist (case-insensitive), the trusted GitHub
Actions `quality-gate` check-run successful on that exact head SHA,
`mergeable_state` of `clean`, and `mergeable` exactly `true`.
Any other missing or unverifiable signal MUST fail closed (skip), and
external/fork pull requests MUST NEVER be auto-merged.

#### Scenario: Verified trusted PR merges automatically
- **WHEN** a same-repository, non-draft PR from a trusted author targeting `main` has trusted `quality-gate` success on its exact head SHA, a clean mergeable state, and `mergeable` strictly `true`
- **THEN** the check-suite workflow squash-merges that exact SHA

#### Scenario: External fork never auto-merges
- **WHEN** a pull request's head repository differs from the repository (or the head repository is unavailable)
- **THEN** auto-merge is skipped with an external-fork reason, regardless of checks or approvals

#### Scenario: Red or pending gate blocks auto-merge
- **WHEN** the `quality-gate` check-run on the exact head SHA is missing, untrusted, incomplete, or not successful
- **THEN** auto-merge is skipped with the corresponding guard reason

### Requirement: Independent QA approval required at the exact SHA for auto-merge
When the classifier required independent QA for the change, the check-suite
workflow SHALL additionally require an authenticated APPROVED review on the
exact head SHA by a trusted QA reviewer distinct from the author; review
evidence SHALL cover all review pages under a fail-closed cap. Dismissed or
changes-requested reviews revoke approval; stale or untrusted approvals never
count; absent or unverifiable review evidence fails closed.

#### Scenario: Stale or dismissed QA approval blocks auto-merge
- **WHEN** independent QA is required and the only approval is on an older SHA or has been dismissed
- **THEN** auto-merge is skipped until a fresh independent approval exists on the exact head SHA

#### Scenario: QA not required needs no approval
- **WHEN** the classifier did not require independent QA and the `independent-qa` check is absent or skipped
- **THEN** auto-merge proceeds without demanding a review approval

#### Scenario: Random public approver never counts
- **WHEN** independent QA is required and the approval on the exact head SHA is from a reviewer outside the trusted allowlist, even if the PR body names that reviewer
- **THEN** auto-merge is skipped with a QA-approval reason

#### Scenario: Bot self-approval requires the documented exception
- **WHEN** the PR author and the approving reviewer are both the QA bot identity and the attestation contains `- QA-Session: independent` with the exact commit/verdict/reviewer match
- **THEN** the approval counts; any other self-approval blocks auto-merge

### Requirement: Delivery-policy changes are never auto-merged
Auto-merge SHALL fetch the Pull Request changed-file list from the GitHub API
and refuse to merge any PR touching a delivery-policy path — `.github/**`
(incl. policy manifest), `scripts/ci/**`, `openspec/config.yaml`,
`cloudflare.config.{ts,js,mjs}`, `astro.config.{mjs,ts}`, or
`wrangler*.{toml,json,jsonc}` — even when
every check is green. Evidence MUST include `previous_filename` so
rename-away changes block. Missing, unverifiable, or over-limit
(>300 files) evidence MUST fail closed.

#### Scenario: Workflow-touching PR blocked even all-green
- **WHEN** a trusted, fully green PR changes a file under `.github/`
- **THEN** auto-merge is skipped with a delivery-policy reason

#### Scenario: Renaming a delivery-policy file away is blocked
- **WHEN** a trusted, fully green PR renames `.github/workflows/ci.yml` (or another delivery-policy path) to a non-policy path, so only `previous_filename` carries the old path
- **THEN** auto-merge is skipped with a delivery-policy reason

#### Scenario: CI script change blocked
- **WHEN** a fully green PR changes a file under `scripts/ci/`
- **THEN** auto-merge is skipped with a delivery-policy reason

#### Scenario: Normal docs or src PR is allowed
- **WHEN** a fully green PR changes only documentation or `src/` paths
- **THEN** the delivery-policy guard does not block the merge

#### Scenario: Unverifiable file list fails closed
- **WHEN** the changed-file list cannot be fetched or the PR changes more than the accepted file limit
- **THEN** auto-merge is skipped with a file-evidence reason

#### Scenario: Bootstrap delivery PR merges via the owner-authorized manual path
- **WHEN** the bootstrap Pull Request introduces the delivery-policy files themselves
- **THEN** it is merged by the agent through the gated manual merge path with Critical review and independent QA, never by the auto-merge workflow

### Requirement: Merge evidence is re-verified immediately before merging
Immediately before the merge call, the check-suite workflow SHALL re-fetch the
PR, its check-runs, reviews, and changed files and re-run the full decision.
A head SHA that moved since the triggering check suite payload, a
`mergeable` value other than `true` (`null`, `false`, or absent), or any
newly failing guard MUST skip the merge
(exit 0 with a reason); the merge request itself is guarded with the exact
head SHA.

#### Scenario: Head moved since the check_suite payload blocks
- **WHEN** the PR head SHA differs from the head SHA carried by the triggering check suite payload
- **THEN** auto-merge is skipped with a stale-evidence reason and the newer suite event re-evaluates

#### Scenario: Mergeability not true blocks
- **WHEN** GitHub reports `mergeable=null`, `mergeable=false`, or no `mergeable` value at decision or merge time
- **THEN** auto-merge is skipped with a mergeability reason (pending or not-true)

#### Scenario: Freshness re-check catches drift
- **WHEN** any guard passes on the first read but fails on the immediate pre-merge re-fetch
- **THEN** the merge is skipped with the freshly failing guard's reason

### Requirement: Re-run CI on review submission and dismissal
CI SHALL also run for submitted, edited, and dismissed pull request review
events on pull requests targeting `main`, classifying them exactly like pull
requests (adaptive diff, never the forced Full CI Suite), so a QA approval or
its dismissal re-evaluates the independent-QA gate against the current head.

#### Scenario: Approval re-runs the independent QA gate
- **WHEN** an independent QA approval is submitted for a PR targeting `main`
- **THEN** CI reruns and the independent QA check evaluates the authenticated review on the exact head commit

#### Scenario: Dismissed approval revokes the gate on rerun
- **WHEN** a previously approving review is dismissed
- **THEN** the review-triggered CI rerun fails the independent QA gate until a fresh approval exists

### Requirement: Durable task ledger
The system SHALL maintain a durable task ledger recording task id, OpenSpec
change, branch, risk, matrix, local results, PR URL, CI attempts, failure
reasons, self-healing attempts, commit SHA, auto-merge status, deployment and
verification status, rollback status, blockers, timings, and unusual waits. It
MUST NOT store secrets and MUST let work resume after agent restart.

#### Scenario: Interrupted session can resume
- **WHEN** an agent session stops mid-task and restarts
- **THEN** the ledger allows the next session to recover the task state, PR, and last CI result

### Requirement: Use existing orchestration
The system MUST reuse existing Muse orchestration or task tooling when
available, MUST NOT assume GitHub Actions can invoke Muse unless that
integration is implemented and verified, and MUST NOT add a permanently running
service if existing orchestration suffices.

#### Scenario: No unverified callback assumption
- **WHEN** GitHub Actions reports a failure
- **THEN** Muse detects it through its verified monitoring mechanism rather than assuming an unimplemented callback
