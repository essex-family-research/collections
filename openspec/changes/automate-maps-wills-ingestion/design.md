# Design

## Context

See `proposal.md`. Muse.AI already has Google Drive MCP access; this repository does not contain the connector or an ingestion API. Wills currently specifies approved-manifest imports and published-only projection. Maps is planned in `build-maps-library`. Platform owns member auth and private media bytes.

## Goals / Non-Goals

**Goals:** repeatable agent uploads, auditable field-level research, deterministic publication rules, reviewer recovery and independent implementation lanes.

**Non-Goals:** running Muse.AI inside public requests, duplicating Drive credentials, permitting inferred identity to trigger publication, or declaring all source files public domain.

## Decisions

### Submission and ownership

Muse.AI reads Drive via its existing MCP connection and submits a versioned manifest plus file bytes through a privileged ingestion contract. The contract uses scoped machine authentication, bounded sizes/types, per-credential request/byte/concurrency quotas, checksum verification, and explicit `413`/`429` responses. Originals go to private R2 bucket `essex-archives` under `maps/` or `wills/`; private object upload and storage mapping belong to the platform service. Collections owns catalogue staging/provenance and publication logic through a narrow service contract. Credential provisioning and platform endpoint implementation need separate owner approval/work; no secrets belong in repo or logs.

Canonical source-version identity is `(source_kind, Drive file ID, checksum)`. A repeated version returns the existing record even with a new request idempotency key. A request key binds to its first canonical payload and result; reuse with a different source/checksum returns a conflict. A new checksum for a known Drive ID creates a staged version and never overwrites a published original.

### Data model and provenance

Stage `source_kind=google-drive`, immutable Drive file ID, revision/checksum, kind `map|will`, object reference, proposed fields, per-field evidence URL/excerpt or inference marker, confidence, validation results and audit events. Use stable catalogue IDs derived from approved source identity, not mutable title or filename. Keep private object keys out of public projections and logs. The owner's authorization to ingest/publish the connected Drive corpus is recorded as collection-level authorization; individual rights labels remain unknown unless evidenced. Verify anonymous direct access is denied for both private prefixes and that old public media paths cannot bypass member checks.

### Research and publication policy

Muse.AI may search broadly on the web and infer optional values. It must distinguish verified, estimated and unknown values, preserving source links and conflict evidence. Automatic publication requires verified identity-critical fields, valid file/checksum, no unresolved duplicate, and required metadata per kind. For Wills, source record ID and surname are required by the current design; for Maps, stable source ID and title/place identity are required. Archive reference can be absent when legitimately unknown, but if supplied as an identity claim it cannot be inferred. Optional inferred fields can publish with an estimated label. Conflicts, ambiguous matches, missing identity or failed integrity enter review. A single opaque confidence score alone is insufficient for auto-publish. A reviewer can correct and publish with audit history; a later agent attempt enters review rather than silently reversing the decision.

Reviewer reads and mutations require the platform's same-host Better Auth session with verified `OWNER` role on every request. `MEMBER` does not grant review rights. Platform owns session verification; Collections owns the review UI and its contract. Failed authorization discloses no draft or evidence data. A server-side publication switch defaults off, is independent of intake, and is checked at the publication boundary. While off, valid submissions remain staged for dry-run.

### Separation and rollout

Keep a shared ingestion envelope and rule engine, with Map/Will-specific field validators and mappers. This avoids duplicate auth, idempotency and provenance behavior without forcing identical metadata models. Wills' approved-manifest importer is the initial/manual path; the ingestion publisher becomes the sole automated writer only after a documented handoff and compatibility test. Ingestion releases after both published projections and protected media contract exist. Use staging then transactional catalogue publication and revision bump; failed steps remain unpublished and retryable. Check actual Cloudflare upload/body limits, R2 transfer options, and plan support before choosing direct stream vs staged transfer. Unsupported capability blocks release rather than being assumed.

### Parallel work boundaries

Freeze manifest schema, ownership and fixtures first. After that, separate agents can build the submission contract, provenance/rule engine, Map adapter, Will adapter and review flow in disjoint file scopes. Integrator owns shared contracts and end-to-end publication tests. External platform upload/auth service is tracked separately and cannot be marked complete by Collections tests alone.

## Risks / Trade-offs

- [Web sources are wrong or disagree] -> Retain evidence, label estimates and hold identity conflicts for review.
- [Duplicate or changed Drive files] -> Key by Drive ID plus checksum/version and require explicit review for ambiguous cross-source matches.
- [Partial upload or publication] -> Stage privately; publish atomically after object verification, with idempotent retry.
- [Machine credential exposure or overbroad scope] -> Scoped auth, audit, no logged secrets and deny-by-default tests.
- [CI, GitHub or Cloudflare plan limitations] -> Follow existing Critical gates and record unsupported capability as a blocker.

## Migration Plan

1. Confirm platform service contract, file limits, scoped auth and dev storage; reconcile Wills importer ownership before coding.
2. Expand dev schema for staging, provenance, audit and map/will adapters; backfill no public rows automatically.
3. Exercise fixtures for valid, inferred, conflicting, duplicate and changed-file cases; then run end-to-end preview against private storage and catalogue APIs.
4. Release ingestion behind disabled publication; validate dry-run against selected Drive samples, enable conditional auto-publication only after privacy and integrity checks pass.
5. Classify diff and run required gates; merge checked commit and verify production with a non-destructive test record. Disable ingestion/publishing on incident; preserve records and use guarded application rollback separately from content recovery.
