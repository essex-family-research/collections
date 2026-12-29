# Proposal

## Why

Original Maps and Wills files are already in Google Drive accessible to Muse.AI through MCP. The catalogues need a repeatable way for Muse.AI to upload files, research metadata and publish eligible records without manual entry.

## What Changes

- Define an authenticated, idempotent ingestion contract for Muse.AI covering Maps and Wills, with upload, metadata, provenance, review and publication states.
- Accept broad web research and labeled inference for optional fields while requiring source-backed identity fields for automatic publication.
- Automatically publish only records that pass file, identity, duplicate and metadata checks; route uncertain or conflicting records to review.
- Preserve Google Drive source identity and file checksum, store originals in private R2 bucket `essex-archives` under `maps/` or `wills/`, and keep private storage mapping separate from public catalogue metadata.
- Integrate publication with the separate Maps change and the in-progress Wills catalogue without claiming platform-owned auth or storage implementation in this repo.

## Capabilities

### New Capabilities

- `archive-ingestion`: Trusted agent submission, deduplication, provenance, review and controlled publication for Maps and Wills.

### Modified Capabilities

None. `wills-catalogue` exists only as an in-progress change, not a durable spec under `openspec/specs/`; implementation must reconcile its published-row contract before merge.

## Impact

- Expected risk: Critical because privileged upload, publication, schema and private-file handling are involved; actual diff classification controls required gates.
- Security boundary: Google Drive MCP access belongs to Muse.AI, not the public site. A machine-authenticated ingestion interface must never expose Drive credentials, private R2 keys or original bytes in public APIs. Reviewer access requires platform-verified `OWNER` identity. Public access remains metadata-only; member-only media rules remain in force.
- Likely code: ingestion contracts/endpoints, Neon staging and provenance tables, importer/publisher, audit/tests, plus separately owned platform private-object service. Existing Wills import design needs contract alignment.
- Out of scope: building a Google Drive MCP connector, changing sibling repositories, creating credentials or paid resources, interpreting every source file as public domain, and production migration without owner-approved deployment controls.
