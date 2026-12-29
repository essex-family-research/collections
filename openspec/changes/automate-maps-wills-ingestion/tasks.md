# Tasks

Execution rule: group 1 freezes shared contracts. Lanes A-D can then work concurrently in disjoint paths; integrator alone changes shared contracts and cross-lane wiring. Reconcile the in-progress Wills importer first. Platform private upload/auth work is an external dependency in its owning repository, never an edit from Collections.

## External prerequisites (blockers, not Collections task progress)

- The delivery-policy owner must resolve High/Critical independent-QA, protected `main`, required `quality-gate`, Auto-Merge and exact checked-commit merge guards documented in `docs/ci/overview.md`; do not weaken checks to proceed.
- The Cloudflare owner must verify scoped credentials, Workers Builds, same-host routing, private R2 access, upload/body limits, billing and rollback readiness on the actual plan. Unsupported or unverified capability blocks release.
- The platform owner must deliver and preview-test private `essex-archives/maps/` and `essex-archives/wills/` upload/media and same-host Better Auth `OWNER` reviewer verification, with anonymous and `MEMBER` denial. Its code and evidence belong to the owning repo.
- Both Map and Will published projections and protected media contracts must be available before ingestion PR integration or merge. Reconcile each table's writer with the corresponding change first; do not mark this change complete from Collections-only tests.

## 1. Integrator: contracts and dependency handoff

- [ ] 1.1 Reconcile source ID, publication state and importer ownership with `build-wills-library` and `build-maps-library`; verify a written ownership matrix in `docs/ingestion/contracts.md` names one automated writer per table and records both changes' handoff tasks.
- [ ] 1.2 Freeze versioned Muse.AI manifest, per-field evidence/inference, response/error and idempotency schemas in `src/lib/ingestion/contracts.ts`; verify fixtures cover canonical Drive ID + checksum precedence, new request key for same version, and conflicting key reuse.
- [ ] 1.3 Define platform private upload to `essex-archives/maps/` and `wills/`, scoped machine auth, callbacks and same-host `OWNER` reviewer-session verification in `docs/ingestion/contracts.md`; verify platform owner acknowledges both contracts and preview tests deny unauthorized upload/review. Record actual Cloudflare limits or block release.
- [ ] 1.4 Assign disjoint lane file paths in `docs/ingestion/lanes.md`; verify no active Wills or Maps agent has overlapping write ownership.

## 2. Lane A: intake API (after 1.2-1.3)

Ownership: `src/pages/api/ingestion/**`, `src/lib/ingestion/intake/**`, `tests/unit/ingestion-intake-*.test.mjs`, `tests/integration/ingestion-intake-*.test.mjs`.

- [ ] 2.1 Implement scoped authenticated manifest submission with strict type/size and per-credential rate/byte/concurrency limits; verify unauthorized/malformed requests and explicit `413`/`429` cases in tests.
- [ ] 2.2 Implement source ID/checksum idempotency and changed-file version handling; verify retry does not create duplicate rows or replace published bytes.
- [ ] 2.3 Integrate platform private upload acknowledgement before acceptance; verify partial upload leaves no public catalogue row and retry succeeds in preview.

## 3. Lane B: provenance and publication engine (after 1.2)

Ownership: `src/lib/ingestion/policy/**`, `migrations/ingestion/**`, `tests/unit/ingestion-policy-*.test.mjs`, `tests/integration/ingestion-policy-*.test.mjs`.

- [ ] 3.1 Add staging, field evidence, conflict, validation and audit tables with least-privilege grants; verify dev-DB tests prevent public read of drafts, evidence secrets and object keys.
- [ ] 3.2 Implement deterministic eligibility checks for verified identity, file integrity, duplicate ambiguity and required fields; verify table-driven tests for publish/review outcomes.
- [ ] 3.3 Implement atomic publication and catalogue revision update with idempotent retry; verify failed transaction leaves no published partial record.
- [ ] 3.4 Preserve estimated labels and source links for optional inferred values while rejecting inferred identity claims; verify public projection tests and contradictory-source fixtures.
- [ ] 3.5 Add a server-side auto-publication switch defaulting off, checked at the publication boundary; verify an eligible submission stays staged while off and publishes only after explicit enable and eligibility recheck.

## 4. Lane C: kind-specific adapters (after 1.2 and catalogue contracts)

Ownership: `src/lib/ingestion/adapters/**`, `tests/unit/ingestion-adapter-*.test.mjs`.

- [ ] 4.1 Map verified Map identity, places, date and preview availability into the Maps catalogue contract; verify fixture tests for unknown and estimated values.
- [ ] 4.2 Map verified Will source ID, surname and nullable fields into the Wills published projection without changing stable UUIDs; verify duplicate and re-import fixture tests.
- [ ] 4.3 Document field mapping and required/optional rules in `docs/ingestion/fields.md`; verify each manifest field has a documented destination or explicit rejection.

## 5. Lane D: reviewer workflow (after 1.2 and policy contract)

Ownership: `src/pages/ingestion-review/**`, `src/scripts/ingestion-review/**`, `tests/e2e/ingestion-review.spec.ts`, `tests/unit/ingestion-review-*.test.mjs`.

- [ ] 5.1 Add reviewer list/detail guarded by platform-verified Better Auth `OWNER` session on every request; verify anonymous and `MEMBER` users cannot read drafts/evidence and review e2e shows held records to `OWNER`.
- [ ] 5.2 Add corrected-field approval/rejection with recorded actor and reason; verify audit and concurrent-update tests prevent silent overwrites or later agent resubmission of reviewer decisions.

## 6. Integrator: end-to-end rollout

- [ ] 6.1 Wire intake, policy, adapters and review only after both catalogues and platform contracts are available; verify valid Map/Will, optional inference, conflict, duplicate, changed-file and partial-upload flows against dev DB and platform preview.
- [ ] 6.2 Run a dry-run on selected Drive-derived samples with auto-publication disabled; verify expected publish/review decisions, anonymous denial of both R2 prefixes and old public paths, and absence of public leaks before enabling publication.
- [ ] 6.3 Classify actual diff and run all selected local gates, including strict OpenSpec, typecheck, unit, integration, build, bundle and targeted e2e; record executed evidence in task ledger.
- [ ] 6.4 Deliver one ingestion PR through repository guards and verify production with a non-destructive test record; record evidence before marking complete.
