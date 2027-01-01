# CI merge result

## ADDED Requirements

### Requirement: One automated required result
`CI / tests-passed` MUST be the single automated test result required for merge. Independent QA, AI reviewer approval, PR-body attestations, and review-triggered CI reruns MUST NOT be mandatory application merge requirements.

#### Scenario: Required test passes
- **WHEN** each affected required test actually completes successfully
- **THEN** `tests-passed` reports PASS

#### Scenario: Test is unrelated
- **WHEN** a test does not apply to the complete diff impact
- **THEN** it is reported NOT REQUIRED and does not block merge

#### Scenario: Required test is unavailable or skipped
- **WHEN** required configuration is missing, change detection fails, or a required job is unexpectedly skipped/cancelled
- **THEN** merge is blocked and the result identifies the blocked condition

#### Scenario: Native auto-merge
- **WHEN** a trusted, non-draft PR has a clean current head and all required checks pass
- **THEN** GitHub Native Auto-Merge may squash merge it under protected `main`
- **AND** fork PRs, drafts, conflicts, and stale heads do not merge

#### Scenario: Large classification diff
- **WHEN** the complete base-to-head diff exceeds the process environment size limit
- **THEN** the aggregator reads the classification artifact and compact job results without truncating or omitting changed-file evidence
