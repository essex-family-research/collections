# Spec Delta

## Purpose

Provide one always-executed, fail-closed `tests-passed` status that proves the
risk classification and every required quality job actually succeeded for the
exact commit proposed for merge.

## ADDED Requirements

### Requirement: Single required tests-passed status
A status check named `tests-passed` SHALL be emitted for every Pull Request to
`main` and SHALL be the decision point for whether the Pull Request is eligible
to auto-merge. It MUST execute even when some jobs are legitimately skipped.

#### Scenario: tests-passed runs for every PR
- **WHEN** any Pull Request targets `main`, including docs or CSS-only changes
- **THEN** the `tests-passed` check is created and reaches a pass or fail conclusion

#### Scenario: Skipped jobs do not suppress tests-passed
- **WHEN** a non-required job is skipped by the adaptive matrix
- **THEN** `tests-passed` still runs and evaluates the required matrix

### Requirement: Verify classification and matrix completion
The aggregator SHALL verify that risk classification completed, the test matrix
was determined, every required job actually ran and succeeded, and no required
job was cancelled, timed out, or skipped unexpectedly.

#### Scenario: All required jobs succeed
- **WHEN** every job required by the matrix completes successfully
- **THEN** `tests-passed` reports success

#### Scenario: Required job cancelled
- **WHEN** a required job is cancelled
- **THEN** `tests-passed` reports failure

#### Scenario: Required job timed out
- **WHEN** a required job times out
- **THEN** `tests-passed` reports failure

### Requirement: Distinguish outcome states and skip semantics
The aggregator SHALL distinguish Passed, Failed, Not Required, Skipped
Unexpectedly, Cancelled, Timed Out, and Blocked. A required job that is skipped
MUST be treated as failure, and Not Required MUST apply only to gates the matrix
legitimately excluded.

#### Scenario: Unexpected skip fails the gate
- **WHEN** a job that the matrix marks required reports skipped
- **THEN** `tests-passed` fails with a Skipped Unexpectedly reason

#### Scenario: Legitimate not-required job is ignored
- **WHEN** a job not in the required matrix is skipped
- **THEN** `tests-passed` treats it as Not Required, not as failure

### Requirement: Fail closed on classifier or aggregator failure
If the classifier fails, the matrix cannot be determined, or the aggregator
itself errors, the `tests-passed` MUST fail and merge MUST be blocked.
`continue-on-error` MUST NOT hide failures of required gates.

#### Scenario: Classifier error blocks merge
- **WHEN** the classification job fails or its output is missing
- **THEN** `tests-passed` fails and the Pull Request is not mergeable

#### Scenario: Aggregator error blocks merge
- **WHEN** the aggregation step throws or cannot read required job results
- **THEN** `tests-passed` fails and the Pull Request is not mergeable

### Requirement: Resist matrix and gate tampering
The aggregation design SHALL prevent a coding agent from unilaterally changing
the required matrix or faking results to pass. Every Pull Request MUST pass the
common evaluation mechanism, workflow path filters MUST NOT suppress creation
of required checks, and the aggregator MUST validate that required gates match
the deterministic classification.

#### Scenario: Pull Request weakens its own required checks
- **WHEN** a Pull Request attempts to modify the classifier, aggregator, or workflow to bypass checks
- **THEN** the change is classified Critical and the independent control prevents self-approval

#### Scenario: Concurrent commit invalidates results
- **WHEN** new commits are pushed after checks completed
- **THEN** merge eligibility requires checks for the latest commit rather than stale results
