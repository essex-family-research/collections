/**
 * Versioned auto-publish eligibility verdict (task 3.4).
 * All-pass or HOLD: any unknown/conflict/failed check holds for review.
 * A PASS is bound to record+policy versions and expires after 60 seconds;
 * publish and studio APPROVE re-run this inside the transition (SQL guard
 * mirrors these checks); a HOLD publish is 409 and a HOLD APPROVE is
 * NO_EFFECT, for human and Muse actors alike. The Muse auto-publish
 * switch additionally stays OFF by default.
 */
import type { RecordKind } from "./contracts.ts";
import type { StoredFile, StoredRecord } from "./records.ts";

export interface EligibilityVerdict {
  kind: RecordKind; id: string; recordVersion: number; policyVersion: number;
  verdict: "PASS" | "HOLD"; reasons: string[]; issuedAt: string; expiresAt: string;
}
export const ELIGIBILITY_TTL_SECONDS = 60;

export function evaluateEligibility(
  record: StoredRecord, files: StoredFile[], duplicate: boolean,
  policyVersion: number, now = new Date(),
): EligibilityVerdict {
  const reasons: string[] = [];
  if (record.status === "PUBLISHED") reasons.push("already_published");
  if (record.status === "DELETED") reasons.push("deleted");
  const f = record.fields as unknown as Record<string, unknown>;
  if (record.kind === "MAP") {
    if (!f.title) reasons.push("missing_title");
    if (!f.place) reasons.push("missing_place");
  } else {
    if (!f.surname) reasons.push("missing_surname");
    if (!f.parish) reasons.push("missing_parish");
    if (!f.yearProved && !f.about) reasons.push("missing_year_or_evidence");
  }
  if (!f.archive || !f.reference) reasons.push("missing_archive_or_reference");
  if (record.downloadRights === "PRIVATE") reasons.push("download_rights_private");
  if (record.publicDisplayRights === "EVIDENCED" &&
      !(typeof record.publicDisplayEvidence === "string" && record.publicDisplayEvidence.trim()))
    reasons.push("public_display_evidence_missing");
  if (record.publicDisplayRights !== "EVIDENCED" &&
      typeof record.publicDisplayEvidence === "string" && record.publicDisplayEvidence.trim())
    reasons.push("public_display_evidence_conflict");
  if (files.length === 0) reasons.push("no_files");
  else if (!files.some((file) => file.rightsStatus === "allowed")) reasons.push("file_rights_not_allowed");
  else if (files.some((file) => file.rightsStatus !== "allowed")) reasons.push("file_rights_conflict");
  if (duplicate) reasons.push("possible_duplicate");
  return {
    kind: record.kind, id: record.id, recordVersion: record.version, policyVersion,
    verdict: reasons.length === 0 ? "PASS" : "HOLD", reasons,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + ELIGIBILITY_TTL_SECONDS * 1000).toISOString(),
  };
}
