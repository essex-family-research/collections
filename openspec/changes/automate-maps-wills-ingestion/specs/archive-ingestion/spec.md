# Spec Delta
## Purpose
Muse ingests multi-asset Will and Map records with evidence, rights and controlled publication across three sources.
## ADDED Requirements
### Requirement: Multi-asset identity and idempotency
The system SHALL distinguish stable record identity from ordered asset versions and SHALL never overwrite published bytes on a changed checksum.
#### Scenario: Robson multi-page Will
- **WHEN** a manifest links multiple ordered scan pages and a PDF to one evidenced Will
- **THEN** one record contains the ordered assets, each checksum tracked separately
#### Scenario: Cross-source duplicate
- **WHEN** a Drive asset and bulk R2 PDF plausibly describe one record without conclusive identity
- **THEN** the candidate enters review rather than creating or merging a published duplicate
#### Scenario: Changed bytes and key reuse
- **WHEN** a known source locator has a new checksum or an idempotency key is reused for another payload
- **THEN** bytes stage as a new version without replacing published bytes, or conflicting key reuse returns 409
### Requirement: Three-source manifest
The system SHALL accept the same versioned record/asset/evidence manifest for Muse's Drive, bulk R2 and chat-file sources, using source-agnostic record identity.
#### Scenario: Bulk PDF batch
- **WHEN** Muse manifests PDFs already staged in private R2
- **THEN** verified checksums attach them to records without browser or chat transfer
#### Scenario: Invalid manifest
- **WHEN** a manifest lacks a supported version, source locator, checksum or record identity
- **THEN** it is rejected without publication
### Requirement: Research before review
The system SHALL record OCR/extraction, web/document evidence, field status verified/estimated/unknown and conflicts before deciding publication.
#### Scenario: Ambiguous file
- **WHEN** a file name does not identify its record
- **THEN** Muse researches contents and sources before queueing an unresolved case with evidence and proposal
#### Scenario: Unsupported claim
- **WHEN** a licence, reference, identity or credit has no evidence
- **THEN** the field remains unknown rather than being invented
### Requirement: Conditional publication and asset rights
The system SHALL require integrity, dedupe clearance, evidenced identity, per-asset rights and an enabled switch for auto-publication; unknown file rights block download independently of published metadata.
#### Scenario: Eligible Will
- **WHEN** a Will has evidenced testator name and place plus evidenced year or documented unknown, no conflict and switch ON
- **THEN** metadata may publish and only rights-allowed assets may be downloaded
#### Scenario: Eligible Map
- **WHEN** a Map has evidenced title/place, no conflict and switch ON
- **THEN** metadata may publish and only rights-allowed assets may be downloaded
#### Scenario: Conflict or switch OFF
- **WHEN** identity sources conflict or the relevant switch is OFF
- **THEN** auto-publication does not occur and the reason is recorded
#### Scenario: Letterhead contact data
- **WHEN** a DOCX transcript contains personal contact details
- **THEN** its original remains held until a reviewed redacted derivative can be served
### Requirement: Private originals and recoverability
The system SHALL store originals under private `essex-archives/maps/` or `wills/`, track OCR/derivatives and reconcile partial/orphan objects.
#### Scenario: Partial upload
- **WHEN** a staged transfer fails checksum completion
- **THEN** no published asset points to it and retry is idempotent
#### Scenario: Orphan object
- **WHEN** reconciliation finds an R2 object without a valid catalogue reference
- **THEN** it is quarantined and audited under retention rules, without public exposure
