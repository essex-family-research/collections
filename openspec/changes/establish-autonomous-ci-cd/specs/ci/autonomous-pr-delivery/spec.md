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

### Requirement: Workflow-run auto-merge executes default-branch code only
Because native GitHub Auto-Merge is disabled and GitHub does not fire
`check_suite` triggers for GitHub-Actions-created suites, automatic merge
SHALL run only through a `workflow_run` workflow triggered by completed `CI`
runs. That workflow SHALL execute from the default branch, check out the
default branch with persisted credentials disabled, and never execute
pull-request code; merge SHALL be a squash merge of the exact verified head
SHA.

#### Scenario: Merge workflow never executes PR code
- **WHEN** the auto-merge workflow runs for a completed `CI` workflow_run
- **THEN** it checks out the default branch and reads PR, check-run, and review state via the GitHub API without executing code from the pull request

### Requirement: workflow_run trigger payload validated fail-closed
Before reading PR evidence, the script SHALL validate the event payload:
`workflow_run` with conclusion `success`, event in {pull_request,
pull_request_review}, path `.github/workflows/ci.yml`, non-empty `head_sha`,
and `head_repository.id` == `repository.id` (both ids present). Any missing
or mismatched clause MUST skip with reasons (exit 0) without merging. An
operator `--pr` override bypasses only this payload check.

#### Scenario: Fork workflow run is blocked
- **WHEN** the triggering run's `head_repository.id` differs from `repository.id` (or either id is missing)
- **THEN** auto-merge skips with a fork reason before any API evidence is read

#### Scenario: Wrong event, path, or conclusion blocks
- **WHEN** the run's event is not pull_request/pull_request_review, its path is not `.github/workflows/ci.yml`, or its conclusion is not success
- **THEN** auto-merge skips with the corresponding payload reason without merging

### Requirement: Candidate PRs resolve from the run's PRs or head SHA
Candidate PRs SHALL come from `workflow_run.pull_requests`. When that list
is empty — common for completed-run deliveries — the script SHALL resolve
candidates by matching open PRs' head SHA against the run's `head_sha`, and
MUST skip with a no-candidate reason when nothing matches.

#### Scenario: Empty pull_requests still resolves the PR
- **WHEN** `workflow_run.pull_requests` is empty but an open PR's head SHA equals the run's `head_sha`
- **THEN** that PR is resolved via the API and evaluated under every merge guard

### Requirement: Squash merge messages are not author-controlled
The merge request SHALL carry an explicit `commit_title` and `commit_message`
generated only from the PR number and the head SHA. The PR title, body,
branch name, and commit messages MUST NOT be copied into the squash commit,
so no author-controlled text or trailers can reach `main` through the merge.

#### Scenario: Deterministic squash message
- **WHEN** auto-merge merges a verified PR
- **THEN** the merge body's title and message contain only the PR number, the head SHA, and fixed automation text

### Requirement: production-verify dispatch failure alerts without unmerging
After a successful merge the script SHALL dispatch `production-verify` with
the merge SHA. If that dispatch fails, the merge MUST NOT be undone, but the
failure SHALL be recorded as an alert in the command output, printed to
stderr, and reflected in a nonzero exit code — never a silent warning.

#### Scenario: Dispatch failure exits nonzero after the merge stands
- **WHEN** the merge succeeds but the production-verify dispatch call fails
- **THEN** the merge remains in place, the output carries the alert, and the CLI exits 1

### Requirement: tests-passed provenance verified when API data allows
When the `tests-passed` check-run's `details_url` resolves a workflow-run id,
the script SHALL fetch that run and require its path to be
`.github/workflows/ci.yml`; a missing path or an unreadable run MUST fail
closed. When no run id is resolvable from the check-run data, the enforced
minimum remains the GitHub Actions app allowlist, exact head-SHA success, and
latest-check-run-wins.

#### Scenario: tests-passed from another workflow blocks
- **WHEN** the resolved workflow-run path of the tests-passed check is not `.github/workflows/ci.yml`
- **THEN** auto-merge skips with a wrong-workflow reason

#### Scenario: Unreadable workflow run fails closed
- **WHEN** the run id resolves but the run cannot be read or carries no path
- **THEN** auto-merge skips with an unverified-provenance reason

### Requirement: Auto-merge requires a trusted exact-green head
Before merging, the auto-merge workflow SHALL re-verify from the GitHub API:
PR open, non-draft, base `main`, head repository identical to the repository,
author in a trusted-author allowlist (case-insensitive), the trusted GitHub
Actions `tests-passed` check-run successful on that exact head SHA,
`mergeable_state` of `clean`, and `mergeable` exactly `true`.
Any other missing or unverifiable signal MUST fail closed (skip), and
external/fork pull requests MUST NEVER be auto-merged.

#### Scenario: Verified trusted PR merges automatically
- **WHEN** a same-repository, non-draft PR from a trusted author targeting `main` has trusted `tests-passed` success on its exact head SHA, a clean mergeable state, and `mergeable` strictly `true`
- **THEN** the auto-merge workflow squash-merges that exact SHA

#### Scenario: External fork never auto-merges
- **WHEN** a pull request's head repository differs from the repository (or the head repository is unavailable)
- **THEN** auto-merge is skipped with an external-fork reason, regardless of checks or approvals

#### Scenario: Red or pending gate blocks auto-merge
- **WHEN** the `tests-passed` check-run on the exact head SHA is missing, untrusted, incomplete, or not successful
- **THEN** auto-merge is skipped with the corresponding guard reason

### Requirement: GitHub Native Auto-Merge uses the test result
Application PRs MUST use GitHub Native Auto-Merge with the exact required
`CI / tests-passed` check. No independent QA, AI review, or PR-body attestation
is a merge requirement. A small enrollment workflow MAY enable Native
Auto-Merge only after successful CI for a trusted same-repository PR whose
current head matches the completed run. GitHub remains responsible for current
required checks, draft state, conflicts, and stale-head rejection.

#### Scenario: Application PR is eligible
- **WHEN** a trusted same-repository application PR targeting `main` has successful `CI / tests-passed` on its current head
- **THEN** the enrollment workflow enables GitHub Native Auto-Merge with squash
- **AND** GitHub merges only while branch protection and mergeability allow it

#### Scenario: Untrusted, draft, fork, or stale PR
- **WHEN** the author is untrusted, the PR is a draft or fork, or the CI SHA no longer matches the PR head
- **THEN** automatic enrollment is skipped

#### Scenario: Test result is absent or unsuccessful
- **WHEN** the exact-head `CI / tests-passed` result is missing, failed, cancelled, or incomplete
- **THEN** the enrollment workflow does not enable Native Auto-Merge

### Requirement: Delivery-policy changes need owner enrollment
Changes to workflows, CI scripts, branch protection, policy configuration,
deployment configuration, or security controls MUST NOT be automatically
enrolled. An owner may enable Native Auto-Merge after reviewing the exact
change and its automated policy/security results. No merge script may call a
direct merge API or bypass required branch protection.

#### Scenario: Critical policy change is excluded from automation
- **WHEN** changed-file evidence includes a current or previous delivery-policy path
- **THEN** the enrollment workflow skips the PR with an owner-enrollment reason

#### Scenario: Rename-away still counts as a policy change
- **WHEN** a delivery-policy file is renamed to a non-policy path
- **THEN** `previous_filename` evidence keeps it outside automatic enrollment

#### Scenario: Unverifiable changed-file evidence
- **WHEN** changed-file evidence is missing, cannot be read, or exceeds the accepted limit
- **THEN** the enrollment workflow skips the PR

### Requirement: Review events do not rerun CI
The CI workflow MUST NOT rerun solely because a PR review was submitted,
dismissed, or edited. Review state is not part of application merge
eligibility; all test results are anchored to the exact commit SHA.

#### Scenario: Review does not trigger another CI run
- **WHEN** a review is submitted, dismissed, or edited on a PR
- **THEN** the workflow does not schedule a review-triggered CI rerun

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
