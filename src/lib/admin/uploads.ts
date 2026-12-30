/**
 * Private staged uploads (task 3.3): stage -> content -> complete.
 * JPG/PNG/PDF/DOCX only, 25 MiB/file, 100 MiB/record. Bytes land in private
 * R2 staging first; nothing is public or linked to the record until the
 * checksum-verified complete step. Incomplete uploads expire and are
 * cleaned up. No corpus upload happens through this code by itself.
 *
 * Atomicity: stage quota, content claim and complete are each a single
 * SQL statement (one transaction) including their audit row where noted,
 * so concurrent requests cannot both pass quota/version/expiry checks.
 * Content is claimed in DB (STAGED -> UPLOADED, version+expiry checked)
 * BEFORE any R2 write, and an UPLOADED upload can never be overwritten.
 */
import {
  AdminError, MAX_FILE_BYTES, MAX_RECORD_BYTES, invalidInput, notFound,
  payloadTooLarge, unsupportedMedia, versionConflict, type RecordKind, type UploadStageInput,
} from "./contracts.ts";
import type { AdminDb, AuditInfo, StoredRecord } from "./records.ts";

export interface R2Like {
  get: (key: string) => Promise<{ body: ReadableStream | ArrayBuffer; size?: number } | null>;
  put: (key: string, value: ArrayBuffer | Uint8Array, options?: unknown) => Promise<unknown>;
  delete: (key: string) => Promise<unknown>;
}
export interface UploadSession {
  id: string; recordId: string; version: number;
  status: "STAGED" | "UPLOADED" | "COMPLETE" | "EXPIRED";
  fileName: string; mimeType: string; byteLength: number; sha256: string;
  stagingKey: string; fileId: string | null; expiresAt: string;
}
export const UPLOAD_TTL_MS = 60 * 60 * 1000;

/** Magic-byte sniffing: declared MIME must match actual file signature. */
export function sniffMagic(mimeType: string, bytes: Uint8Array): boolean {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  switch (mimeType) {
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "application/pdf": return starts(0x25, 0x50, 0x44, 0x46, 0x2d); // %PDF-
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return starts(0x50, 0x4b, 0x03, 0x04); // PK zip container
    default: return false;
  }
}
/**
 * Read a request body with a hard cap, aborting as soon as the cap is
 * exceeded instead of buffering an unbounded body first.
 */
export async function readBounded(request: Request, cap: number): Promise<ArrayBuffer> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isSafeInteger(n) || n < 0) throw invalidInput("Content-Length is invalid.");
    if (n > MAX_FILE_BYTES) throw payloadTooLarge();
    if (n > cap) throw invalidInput("Uploaded byte length does not match the staged declaration.", { field: "byteLength" });
  }
  if (!request.body) return new ArrayBuffer(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FILE_BYTES) { await reader.cancel().catch(() => {}); throw payloadTooLarge(); }
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw invalidInput("Uploaded byte length does not match the staged declaration.", { field: "byteLength" });
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out.buffer;
}

function rowToUpload(r: Record<string, unknown>): UploadSession {
  return {
    id: String(r.id), recordId: String(r.recordId), version: Number(r.version),
    status: r.status as UploadSession["status"], fileName: String(r.fileName),
    mimeType: String(r.mimeType), byteLength: Number(r.byteLength), sha256: String(r.sha256),
    stagingKey: String(r.stagingKey), fileId: (r.fileId as string | null) ?? null,
    expiresAt: new Date(String(r.expiresAt)).toISOString(),
  };
}
const UPLOAD_COLUMNS = `id, record_id AS "recordId", version, status, file_name AS "fileName",
  mime_type AS "mimeType", byte_length AS "byteLength", sha256,
  staging_key AS "stagingKey", file_id AS "fileId", expires_at AS "expiresAt"`;

export async function getUpload(db: AdminDb, recordId: string, uploadId: string): Promise<UploadSession | null> {
  const rows = await db.query(
    `SELECT ${UPLOAD_COLUMNS} FROM collections.admin_uploads
     WHERE record_id = $1::uuid AND id = $2::uuid`, [recordId, uploadId]);
  return rows.length ? rowToUpload(rows[0]) : null;
}

export async function stageUpload(
  db: AdminDb, record: StoredRecord, actorId: string, input: UploadStageInput,
  uploadId: string, now = new Date(), auditInfo?: AuditInfo,
): Promise<UploadSession> {
  if (input.byteLength < 1 || input.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
  const stagingKey = `admin-staging/${record.id}/${uploadId}`;
  const expiresAt = new Date(now.getTime() + UPLOAD_TTL_MS);
  // Quota check + insert + audit in one statement, serialised per record by
  // locking the record row: concurrent stages cannot both pass the quota.
  const rows = await db.query(
    `WITH rec AS (
       SELECT id FROM collections.admin_records WHERE id = $2::uuid AND status <> 'DELETED' FOR UPDATE),
     ins AS (
       INSERT INTO collections.admin_uploads
         (id, record_id, version, status, file_name, mime_type, byte_length, sha256, staging_key, actor_id, expires_at)
       SELECT $1::uuid,$2::uuid,1,'STAGED',$3,$4,$5,$6,$7,$8,$9
       WHERE EXISTS (SELECT 1 FROM rec)
         AND $5 <= ${MAX_FILE_BYTES}
         AND (SELECT COALESCE(sum(byte_length),0) FROM collections.admin_files WHERE record_id = $2::uuid)
           + (SELECT COALESCE(sum(byte_length),0) FROM collections.admin_uploads
              WHERE record_id = $2::uuid AND status IN ('STAGED','UPLOADED') AND expires_at > now())
           + $5 <= ${MAX_RECORD_BYTES}
       RETURNING ${UPLOAD_COLUMNS}),
     aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $10,$11,$12,$13,$2::uuid,'SUCCESS',$14,$15,NULL,to_jsonb(ins)
       FROM ins WHERE $10::text IS NOT NULL RETURNING id)
     SELECT ins.* FROM ins`,
    [uploadId, record.id, input.fileName, input.mimeType, input.byteLength,
     input.sha256, stagingKey, actorId, expiresAt.toISOString(),
     auditInfo?.actorKind ?? null, auditInfo?.actorId ?? null, auditInfo?.action ?? null,
     record.kind, auditInfo?.reason ?? null, auditInfo?.requestId ?? null]);
  if (!rows.length) throw payloadTooLarge("Record exceeds the 100 MiB limit.");
  return rowToUpload(rows[0]);
}

export async function putUploadContent(
  db: AdminDb, bucket: R2Like, upload: UploadSession, bytes: ArrayBuffer,
  contentType: string | null, ifMatch: number,
): Promise<UploadSession> {
  if (upload.status === "COMPLETE") throw versionConflict(upload.version);
  if (upload.status === "UPLOADED")
    throw new AdminError(409, "invalid_status_transition", "Upload content was already received and cannot be overwritten.");
  if (upload.status === "EXPIRED" || Date.parse(upload.expiresAt) <= Date.now())
    throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
  if (ifMatch !== upload.version) throw versionConflict(upload.version);
  if (contentType && contentType.split(";")[0].trim() !== upload.mimeType)
    throw unsupportedMedia("Content-Type does not match the staged file type.");
  if (bytes.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
  if (bytes.byteLength !== upload.byteLength)
    throw invalidInput("Uploaded byte length does not match the staged declaration.", { field: "byteLength" });
  if (!sniffMagic(upload.mimeType, new Uint8Array(bytes)))
    throw unsupportedMedia("File contents do not match the declared file type.");
  // DB claim first (status/version/expiry rechecked in SQL): only the claim
  // winner writes to R2, so staged bytes can never be overwritten by a race.
  const claimed = await db.query(
    `UPDATE collections.admin_uploads SET status = 'UPLOADED', version = version + 1, updated_at = now()
     WHERE id = $1::uuid AND version = $2 AND status = 'STAGED' AND expires_at > now()
     RETURNING ${UPLOAD_COLUMNS}`,
    [upload.id, upload.version]);
  if (!claimed.length) {
    const current = await getUpload(db, upload.recordId, upload.id);
    if (current && (current.status === "EXPIRED" || Date.parse(current.expiresAt) <= Date.now()))
      throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
    throw versionConflict(current?.version ?? upload.version);
  }
  const session = rowToUpload(claimed[0]);
  try {
    await bucket.put(upload.stagingKey, bytes);
  } catch (error) {
    // Release the claim so the client can retry content with the new version.
    await db.query(
      `UPDATE collections.admin_uploads SET status = 'STAGED', version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND version = $2 AND status = 'UPLOADED'`,
      [upload.id, session.version]).catch(() => []);
    throw error;
  }
  return session;
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function readAllCapped(body: ReadableStream | ArrayBuffer, size?: number): Promise<ArrayBuffer> {
  if (typeof size === "number" && size > MAX_FILE_BYTES) throw payloadTooLarge();
  if (body instanceof ArrayBuffer) {
    if (body.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
    return body;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_FILE_BYTES) { await reader.cancel().catch(() => {}); throw payloadTooLarge(); }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.byteLength; }
  return out.buffer;
}

export interface CompleteResult { id: string; version: number; status: "COMPLETE"; fileId: string }
export async function completeUpload(
  db: AdminDb, bucket: R2Like, record: StoredRecord, upload: UploadSession,
  declaredSha256: string, ifMatch: number, fileId: string, auditInfo?: AuditInfo,
): Promise<CompleteResult> {
  if (upload.status === "COMPLETE" && upload.fileId) {
    // Idempotent retry: same result, no second file, no version change.
    return { id: upload.id, version: upload.version, status: "COMPLETE", fileId: upload.fileId };
  }
  if (upload.status !== "UPLOADED")
    throw new AdminError(409, "invalid_status_transition", "Upload content has not been received yet.");
  if (Date.parse(upload.expiresAt) <= Date.now())
    throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
  if (ifMatch !== upload.version) throw versionConflict(upload.version);
  if (declaredSha256 !== upload.sha256)
    throw new AdminError(422, "invalid_checksum", "Checksum does not match the staged declaration.");
  const object = await bucket.get(upload.stagingKey);
  if (!object) throw new AdminError(503, "dependency_unavailable", "Staged file is temporarily unavailable.");
  const bytes = await readAllCapped(object.body, object.size);
  if (bytes.byteLength !== upload.byteLength)
    throw new AdminError(422, "invalid_checksum", "Uploaded bytes do not match the declared length.");
  if (!sniffMagic(upload.mimeType, new Uint8Array(bytes)))
    throw unsupportedMedia("File contents do not match the declared file type.");
  if ((await sha256Hex(bytes)) !== upload.sha256)
    throw new AdminError(422, "invalid_checksum", "Uploaded bytes do not match the declared checksum.");
  const prefix = record.kind === "MAP" ? "maps" : "wills";
  const r2Key = `${prefix}/${record.id}/${fileId}-${upload.fileName}`;
  await bucket.put(r2Key, bytes);
  // File row + upload completion + record version + audit in ONE statement,
  // with expiry/version/status rechecked under the upload row lock. If the
  // guard fails nothing is linked and the copied object is removed.
  let rows: Record<string, unknown>[];
  try {
    rows = await db.query(
      `WITH locked AS (
         SELECT id FROM collections.admin_uploads
         WHERE id = $1::uuid AND record_id = $2::uuid AND version = $3
           AND status = 'UPLOADED' AND expires_at > now() FOR UPDATE),
       ins AS (
         INSERT INTO collections.admin_files
           (id, record_id, file_name, mime_type, byte_length, sha256, r2_key, rights_status, sequence)
         SELECT $4::uuid,$2::uuid,$5,$6,$7,$8,$9,'unknown',
           (SELECT COALESCE(max(sequence),-1)+1 FROM collections.admin_files WHERE record_id = $2::uuid)
         WHERE EXISTS (SELECT 1 FROM locked) RETURNING id),
       upd AS (
         UPDATE collections.admin_uploads SET status = 'COMPLETE', file_id = $4::uuid,
           version = version + 1, updated_at = now()
         WHERE id = $1::uuid AND EXISTS (SELECT 1 FROM ins) RETURNING version),
       rec AS (
         UPDATE collections.admin_records SET version = version + 1, updated_at = now()
         WHERE id = $2::uuid AND EXISTS (SELECT 1 FROM upd) RETURNING id),
       aud AS (
         INSERT INTO collections.admin_audit
           (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
         SELECT $10,$11,$12,$13,$2::uuid,'SUCCESS',$14,$15,$16::jsonb,
           jsonb_build_object('uploadId',$1::text,'fileId',$4::text,'status','COMPLETE')
         FROM upd WHERE $10::text IS NOT NULL RETURNING id)
       SELECT upd.version AS version FROM upd`,
      [upload.id, record.id, upload.version, fileId, upload.fileName, upload.mimeType,
       upload.byteLength, upload.sha256, r2Key,
       auditInfo?.actorKind ?? null, auditInfo?.actorId ?? null, auditInfo?.action ?? null,
       record.kind, auditInfo?.reason ?? null, auditInfo?.requestId ?? null,
       auditInfo?.before === undefined ? null : JSON.stringify(auditInfo.before)]);
  } catch (error) {
    await bucket.delete(r2Key).catch(() => {});
    throw error;
  }
  if (!rows.length) {
    await bucket.delete(r2Key).catch(() => {});
    const current = await getUpload(db, record.id, upload.id);
    if (current?.status === "COMPLETE" && current.fileId)
      return { id: current.id, version: current.version, status: "COMPLETE", fileId: current.fileId };
    if (current && (current.status === "EXPIRED" || Date.parse(current.expiresAt) <= Date.now()))
      throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
    throw versionConflict(current?.version ?? upload.version);
  }
  try { await bucket.delete(upload.stagingKey); } catch { /* staging cleanup is best-effort */ }
  return { id: upload.id, version: Number(rows[0].version), status: "COMPLETE", fileId };
}

/** Expire + delete staged partials. Bounded; safe to call opportunistically. */
export async function cleanupExpiredUploads(db: AdminDb, bucket: R2Like, limit = 50): Promise<number> {
  const rows = await db.query(
    `SELECT id, staging_key AS "stagingKey" FROM collections.admin_uploads
     WHERE status IN ('STAGED','UPLOADED') AND expires_at <= now()
     ORDER BY expires_at LIMIT $1`, [limit]);
  for (const row of rows) {
    try { await bucket.delete(String(row.stagingKey)); } catch { /* keep expiring others */ }
    await db.query(
      `UPDATE collections.admin_uploads SET status = 'EXPIRED', version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND status IN ('STAGED','UPLOADED')`, [String(row.id)]);
  }
  return rows.length;
}
export { notFound };
export type { RecordKind };
