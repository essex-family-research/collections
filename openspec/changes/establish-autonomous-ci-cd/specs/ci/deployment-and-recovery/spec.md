# Spec Delta

## Purpose

Automatically deploy verified `main` commits to Production on Cloudflare,
verify the live result against the expected release, and recover safely when a
deployment fails without risking data integrity.

## ADDED Requirements

### Requirement: Automatic Production deployment from main
After a Pull Request merges to protected `main`, Cloudflare SHALL automatically
build and deploy Production via one official mechanism (Cloudflare Workers
Builds with GitHub integration preferred). Normal deployments MUST NOT require
manual approval, and Production credentials MUST NOT be used in Pull Request CI.

#### Scenario: Merge triggers deployment
- **WHEN** a verified Pull Request is merged into `main`
- **THEN** Cloudflare builds and deploys the new Production version automatically

#### Scenario: Feature branch is never Production
- **WHEN** a commit exists only on a feature branch
- **THEN** it is not deployed to Production

### Requirement: Verify deployment identity and ordering
Deployment SHALL correspond to a specific commit SHA, use the correct Worker,
and avoid race conditions: an older deployment MUST NOT overwrite a newer one,
and preview credentials MUST NOT be used for Production.

#### Scenario: Deployment matches expected commit
- **WHEN** a Production deployment completes for commit A
- **THEN** the deployed commit SHA is verifiable as commit A

#### Scenario: Older deployment cannot overwrite newer
- **WHEN** an older queued deployment would replace a newer successful deployment
- **THEN** it is rejected or superseded so the newer version remains live

### Requirement: Pre-activation verification
Before the first automatic Production deployment is activated, the system SHALL
confirm the correct Worker, repository, domain, and credentials and confirm no
other Essex Family Search application is affected. Missing Workers or routing
MUST be recorded rather than overwriting an active Worker.

#### Scenario: Missing Production Worker is recorded
- **WHEN** no Production Worker or routing exists for Collections
- **THEN** the condition is reported as missing instead of creating or overwriting infrastructure without authorization

### Requirement: Verify every Production deployment
After each Production deployment the system SHALL verify completion, the
expected commit SHA, correct Worker identity and route/domain, `/api/health`
HTTP success and response structure/service identity, absence of serious
runtime errors, and affected pages/features. Checks MUST be non-destructive,
bounded by retries and timeouts, and task completion requires successful
verification, not merely green CI.

#### Scenario: Healthy deployment passes verification
- **WHEN** the new deployment returns a valid `/api/health` with service `collections` and the expected status
- **THEN** post-deployment verification succeeds

#### Scenario: Runtime failure is detected
- **WHEN** `/api/health` fails or the deployed commit SHA differs from the expected commit
- **THEN** verification fails and recovery is triggered

#### Scenario: Non-destructive production checks
- **WHEN** verification exercises Production endpoints
- **THEN** it performs no destructive database or content operations

### Requirement: Safe automatic rollback
On verified serious Production failure the system SHALL identify the last
stable version, confirm rollback safety, restore it using a supported Cloudflare
mechanism, re-verify Production, record an incident, analyze root cause, and
open a fix Pull Request through the normal gates.

#### Scenario: Verified failure rolls back to stable version
- **WHEN** a Production deployment is confirmed broken by health or smoke evidence and rollback is safe
- **THEN** the previous stable version is restored and Production is re-verified

#### Scenario: Recovery creates a fix PR
- **WHEN** rollback restores Production
- **THEN** an incident is recorded and a fix Pull Request is created through the normal quality gates

### Requirement: Rollback safety guards
The system MUST NOT roll back for a transient network error, MUST NOT roll back
when a newer successful deployment exists, MUST NOT roll back when database
schema or data is incompatible with the older version, and MUST NOT delete or
overwrite database data to roll back. Application, infrastructure, database,
and content recovery SHALL be distinguished.

#### Scenario: Transient error does not trigger rollback
- **WHEN** a single health check fails due to a temporary network error
- **THEN** no rollback is performed

#### Scenario: Incompatible database blocks automatic rollback
- **WHEN** the new release requires a database schema incompatible with the previous version
- **THEN** automatic rollback is not performed and a blocker is reported

#### Scenario: Unsafe rollback blocks further deploys
- **WHEN** rollback is determined to be unsafe
- **THEN** further deployments are blocked where possible and a recovery plan is reported

#### Scenario: No infinite rollback loop
- **WHEN** a restored version also fails verification
- **THEN** the system does not loop rollback and redeploy indefinitely

### Requirement: Rollback target verified before execution
Before any rollback mutation, the system SHALL verify from the deployments/
versions evidence that the stable target version id exists and that the
current active deployment corresponds to the failed reference. Missing,
unverifiable, or contradictory evidence MUST block the rollback.

#### Scenario: Stable version absent from the evidence blocks
- **WHEN** the stable version id is not present in the deployments/versions list
- **THEN** the rollback is blocked before any POST with a target-evidence reason

#### Scenario: Active deployment is not the failed ref blocks
- **WHEN** a newer deployment is active than the failed reference
- **THEN** the rollback is blocked before any POST

### Requirement: Post-rollback verification without looping
After a rollback mutation, when the production URL is configured, the system
SHALL poll the health endpoint with bounded attempts until the full health
contract passes — the production-verification checks for HTTP status, service
identity, and version, plus commit equal to the stable sha.
Verification failure MUST exit with an error and MUST
NOT trigger another rollback. With no production URL the result SHALL be
reported as unverified rather than claimed successful.

#### Scenario: Health never reaches the stable commit
- **WHEN** bounded health polling never observes the stable commit after a rollback
- **THEN** the command fails with a clear message instructing not to re-run rollback

#### Scenario: Production URL unset reports unverified
- **WHEN** no production URL is configured after a rollback mutation
- **THEN** the verification result is reported as unverified, not as a pass

### Requirement: Rollback test mode cannot target production
Executing rollback against a Worker identity different from the one declared
in configuration SHALL require an explicit test-mode environment flag AND a
worker name identifying it as a rollback test target; anything else MUST be
blocked. When configuration declares no Worker identity at all (the declared
identity is unavailable or unparseable), execution SHALL fail closed — there
is nothing to verify the requested worker name against.

#### Scenario: Test mode with a named test Worker is allowed
- **WHEN** test mode is enabled and the worker name identifies a rollback test target
- **THEN** execution proceeds against that non-production Worker under the remaining guards

#### Scenario: Mismatched worker without test mode blocks
- **WHEN** the worker name differs from the declared identity without the test-mode flag, or the flag is set but the name does not identify a test target
- **THEN** execution is blocked with a worker-identity reason

#### Scenario: No declared worker identity blocks execution
- **WHEN** `--execute` is requested while no Worker identity is declared in configuration
- **THEN** execution is blocked with a worker-identity-undeclared reason before any mutation

### Requirement: Preview environment is optional and isolated
A Preview environment SHALL be created only when needed (for example, High or
Critical changes requiring Cloudflare runtime testing). It MUST be isolated
from Production routes, custom domains, write credentials, real data, and
Production Better Auth. Small CSS changes MUST NOT require a Preview deployment
when local E2E and CI suffice.

#### Scenario: Small CSS change needs no Preview
- **WHEN** a Low risk CSS change is verified by local E2E and CI
- **THEN** no Preview deployment is required

#### Scenario: Preview cannot affect Production
- **WHEN** a Preview deployment is created
- **THEN** it has no Production route, custom domain, or Production write credentials

### Requirement: Scheduled full verification
The system SHALL run a periodic Full CI (nightly by default) covering dependency
integrity, security audit, type checking, full unit tests, OpenSpec validation,
build, Cloudflare bundle validation, integration tests, and E2E regression, and
SHALL provide a weekly maintenance review. Frequency MAY be tuned for cost, and
major dependency upgrades MUST NOT be applied without compatibility checks.

#### Scenario: Nightly Full CI runs
- **WHEN** the nightly schedule fires
- **THEN** the Full CI Suite runs and failures can be handed to automated repair

#### Scenario: Major dependency upgrade requires compatibility check
- **WHEN** a major dependency upgrade is proposed
- **THEN** it is not merged without compatibility verification
