# Spec Delta

## Purpose

Select and execute exactly the quality gates a change's risk requires, while
never skipping a mandatory gate, so feedback stays fast without weakening
correctness or security.

## ADDED Requirements

### Requirement: Select gates from the adaptive matrix
Quality gates SHALL be selected from a risk-to-gate matrix. Low requires
installation, build, and targeted E2E. Medium adds type checking and unit tests.
High adds dependency integrity, security audit, OpenSpec validation, bundle
validation, and integration tests. Critical adds security review and rollback
readiness. Independent QA is required only for delivery-policy changes.

#### Scenario: Low risk runs targeted gates only
- **WHEN** a presentation-only CSS change is classified Low
- **THEN** reproducible install, build, and targeted E2E run, and full security audit and unit tests are not required

#### Scenario: High risk runs security and integration gates
- **WHEN** a change is classified High
- **THEN** dependency integrity, security audit, type check, unit tests, OpenSpec validation, build, bundle validation, integration tests and E2E are required

#### Scenario: Critical risk runs the Full CI Suite
- **WHEN** a change is classified Critical
- **THEN** the Full CI Suite plus independent security review and rollback readiness verification are required

#### Scenario: Delivery-policy change requires independent QA
- **WHEN** a change touches a delivery-policy file, including the old path of a rename
- **THEN** independent QA is required in addition to the risk-based test gates

### Requirement: Reproducible installation always runs
Every Pull Request SHALL install dependencies reproducibly with `npm ci`
against the committed `package-lock.json` before running other gates.

#### Scenario: Lockfile is the install source
- **WHEN** the CI workflow starts quality checks
- **THEN** it uses `npm ci` rather than an unpinned install

### Requirement: Reuse build and test artifacts safely
The system SHOULD reuse build or test artifacts when safe. If E2E already runs
against the production build of the commit under test, an additional duplicate
production build MUST NOT be run.

#### Scenario: No duplicate build for CSS change
- **WHEN** targeted E2E runs against the production build of the tested commit
- **THEN** a second production build job is not executed

### Requirement: Run targeted tests only, skip nothing mandatory
The system SHALL NOT run unrelated tests merely because they exist in the
repository, and SHALL NOT skip a required gate to save time.

#### Scenario: Unrelated feature suites are not run
- **WHEN** only the Wills download button changes and it is not a shared component
- **THEN** unrelated Maps E2E fixtures are not run

#### Scenario: Mandatory gate is never skipped for speed
- **WHEN** the matrix marks a gate as required for the detected risk
- **THEN** that gate must execute before merge even if time or cost is a concern

### Requirement: Select E2E and visual tests by impact
E2E and visual QA tests SHALL be selectable by affected page, component, user
journey, feature, and risk level. Authentication changes MUST exercise every
related document-access flow.

#### Scenario: Authentication change exercises all access flows
- **WHEN** authentication or authorization changes
- **THEN** E2E covers every related document access and download flow

#### Scenario: Visual QA runs when interface changes
- **WHEN** a change affects rendered interface output
- **THEN** visual and responsive QA for the affected view runs when applicable

### Requirement: Complete local pre-PR quality gates
Before opening a Pull Request, the coding workflow SHALL analyze the request,
classify risk, implement on a feature branch, run the required local gates,
fix failures, rerun affected gates, verify the final diff and absence of
secrets/unrelated files, and confirm all required local gates pass.

#### Scenario: PR is opened only after local gates pass
- **WHEN** a required local quality gate fails
- **THEN** no Pull Request is opened until the failure is fixed and the gate reruns successfully

#### Scenario: Unrunnable local gate is recorded
- **WHEN** a required gate cannot run locally
- **THEN** the reason is recorded and CI must run that gate before merge

### Requirement: Report gate outcomes truthfully
A gate SHALL be reported as passed only when it actually executed successfully.
If verification did not run, the result MUST NOT claim it passed.

#### Scenario: Unexecuted gate is not reported as passed
- **WHEN** a check was not executed
- **THEN** its reported outcome is not Passed
