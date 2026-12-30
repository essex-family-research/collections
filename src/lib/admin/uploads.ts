/**
 * Private staged uploads (task 3.3): stage -> content -> complete.
 * JPG/PNG/PDF/DOCX only, 25 MiB/file, 100 MiB/record. Bytes land in private
 * R2 staging first; nothing is public or linked to the record until the
 * checksum-verified complete step. Incomplete uploads expire and are
 * cleaned up. No corpus upload happens through this code by itself.
 */
import {
  AdminError, MAX_FILE_BYTES, MAX_RECORD_BYTES, invalidInput, notFound,
  payloadTooLarge, versionConflict, type RecordKind, type UploadStageInput,
} from "./contracts.ts";
import { recordFileBytes, type AdminDb, type StoredRecord } from "./records.ts";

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
  uploadId: string, now = new Date(),
): Promise<UploadSession> {
  const existing = await recordFileBytes(db, record.id);
  const staged = await db.query(
    `SELECT COALESCE(sum(byte_length),0)::bigint AS total FROM collections.admin_uploads
     WHERE record_id = $1::uuid AND status IN ('STAGED','UPLOADED') AND expires_at > now()`,
    [record.id]);
  if (existing + Number(staged[0]?.total ?? 0) + input.byteLength > MAX_RECORD_BYTES)
    throw payloadTooLarge("Record exceeds the 100 MiB limit.");
  const stagingKey = `admin-staging/${record.id}/${uploadId}`;
  const expiresAt = new Date(now.getTime() + UPLOAD_TTL_MS);
  const rows = await db.query(
    `INSERT INTO collections.admin_uploads
       (id, record_id, version, status, file_name, mime_type, byte_length, sha256, staging_key, actor_id, expires_at)
     VALUES ($1::uuid,$2::uuid,1,'STAGED',$3,$4,$5,$6,$7,$8,$9)
     RETURNING ${UPLOAD_COLUMNS}`,
    [uploadId, record.id, input.fileName, input.mimeType, input.byteLength,
     input.sha256, stagingKey, actorId, expiresAt.toISOString()]);
  return rowToUpload(rows[0]);
}

export async function putUploadContent(
  db: AdminDb, bucket: R2Like, upload: UploadSession, bytes: ArrayBuffer,
  contentType: string | null, ifMatch: number,
): Promise<UploadSession> {
  if (upload.status === "COMPLETE") throw versionConflict(upload.version);
  if (upload.status === "EXPIRED" || Date.parse(upload.expiresAt) <= Date.now())
    throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
  if (ifMatch !== upload.version) throw versionConflict(upload.version);
  if (contentType && contentType.split(";")[0].trim() !== upload.mimeType)
    throw new AdminError(415, "unsupported_media_type", "Content-Type does not match the staged file type.");
  if (bytes.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
  if (bytes.byteLength !== upload.byteLength)
    throw invalidInput("Uploaded byte length does not match the staged declaration.", { field: "byteLength" });
  await bucket.put(upload.stagingKey, bytes);
  const rows = await db.query(
    `UPDATE collections.admin_uploads SET status = 'UPLOADED', version = version + 1, updated_at = now()
     WHERE id = $1::uuid AND version = $2 RETURNING ${UPLOAD_COLUMNS}`,
    [upload.id, upload.version]);
  if (!rows.length) throw versionConflict(upload.version);
  return rowToUpload(rows[0]);
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function readAll(body: ReadableStream | ArrayBuffer): Promise<ArrayBuffer> {
  if (body instanceof ArrayBuffer) return body;
  return await new Response(body).arrayBuffer();
}

export interface CompleteResult { id: string; version: number; status: "COMPLETE"; fileId: string }
export async function completeUpload(
  db: AdminDb, bucket: R2Like, record: StoredRecord, upload: UploadSession,
  declaredSha256: string, ifMatch: number, fileId: string,
): Promise<CompleteResult> {
  if (upload.status === "COMPLETE" && upload.fileId) {
    // Idempotent retry: same result, no second file, no version change.
    return { id: upload.id, version: upload.version, status: "COMPLETE", fileId: upload.fileId };
  }
  if (upload.status !== "UPLOADED")
    throw new AdminError(409, "invalid_status_transition", "Upload content has not been received yet.");
  if (ifMatch !== upload.version) throw versionConflict(upload.version);
  if (declaredSha256 !== upload.sha256)
    throw new AdminError(422, "invalid_checksum", "Checksum does not match the staged declaration.");
  const object = await bucket.get(upload.stagingKey);
  if (!object) throw new AdminError(503, "dependency_unavailable", "Staged file is temporarily unavailable.");
  const bytes = await readAll(object.body);
  if ((await sha256Hex(bytes)) !== upload.sha256)
    throw new AdminError(422, "invalid_checksum", "Uploaded bytes do not match the declared checksum.");
  const prefix = record.kind === "MAP" ? "maps" : "wills";
  const r2Key = `${prefix}/${record.id}/${fileId}-${upload.fileName}`;
  await bucket.put(r2Key, bytes);
  const seq = await db.query(
    `SELECT COALESCE(max(sequence),-1)+1 AS next FROM collections.admin_files WHERE record_id = $1::uuid`,
    [record.id]);
  await db.query(
    `INSERT INTO collections.admin_files
       (id, record_id, file_name, mime_type, byte_length, sha256, r2_key, rights_status, sequence)
     VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,$7,'unknown',$8)`,
    [fileId, record.id, upload.fileName, upload.mimeType, upload.byteLength,
     upload.sha256, r2Key, Number(seq[0]?.next ?? 0)]);
  const rows = await db.query(
    `UPDATE collections.admin_uploads SET status = 'COMPLETE', file_id = $3::uuid,
       version = version + 1, updated_at = now()
     WHERE id = $1::uuid AND version = $2 RETURNING version`,
    [upload.id, upload.version, fileId]);
  if (!rows.length) throw versionConflict(upload.version);
  // File list changed: record version moves so stale editors reload.
  await db.query(
    `UPDATE collections.admin_records SET version = version + 1, updated_at = now() WHERE id = $1::uuid`,
    [record.id]);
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
       WHERE id = $1::uuid`, [String(row.id)]);
  }
  return rows.length;
}
export { notFound };
export type { RecordKind };
