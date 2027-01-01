# CI test selection

## ADDED Requirements

### Requirement: Select tests from complete diff impact
The CI workflow MUST classify the full base-to-head diff deterministically, including rename source/destination and deleted paths. Unknown or ambiguous impact MUST expand to the full relevant automated suite.

#### Scenario: Documentation-only change
- **WHEN** every changed path is documentation and no runtime dependency is changed
- **THEN** application build, application tests, E2E, and database tests are not required

#### Scenario: CSS-only change
- **WHEN** every changed runtime line is presentation styling
- **THEN** install, build, and targeted visual/UI checks run
- **AND** database tests do not run

#### Scenario: Frontend change
- **WHEN** frontend logic changes without backend/database impact
- **THEN** typecheck, relevant unit tests, targeted E2E, and build run
- **AND** backend/database integration tests are not required

#### Scenario: Backend or database change
- **WHEN** API/backend/database query/schema files change
- **THEN** relevant integration and affected application tests run
- **AND** a missing required disposable database environment is reported as blocked, never passed by skip

#### Scenario: Dependency or CI policy change
- **WHEN** a lockfile, dependency, workflow, or CI policy changes
- **THEN** integrity/audit checks and the full relevant regression suite run
