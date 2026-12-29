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
