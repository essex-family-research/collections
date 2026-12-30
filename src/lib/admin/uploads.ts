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
 * Quota and file sequence use atomic counters on the record row
 * (reserved_bytes / next_file_sequence): a single-row UPDATE ... WHERE
 * counter + n <= limit is rechecked against the newest committed row
 * after any lock wait (READ COMMITTED EvalPlanQual), unlike an aggregate
 * subquery, which reads the statement-start snapshot and would let two
 * concurrent stages/completes both pass. reserved_bytes counts files +
 * STAGED/UPLOADED uploads; it is incremented at stage, unchanged at
 * complete (staged -> file), and decremented atomically when an upload
 * expires. Expired reservations are released by cleanup (awaited,
 * record-scoped, before staging), so an uncleaned expired upload can only
 * cause a retryable false quota rejection, never an over-admission.
 * Content is claimed in DB (STAGED -> UPLOADED, version+expiry checked,
 * audit row in the same statement) BEFORE any R2 write; an UPLOADED
 * upload can never be overwritten with different bytes, but an identical
 * retry is an idempotent replay (and re-puts if the object is missing).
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

/** Entry names from zip central-directory headers (PK 01 02), falling
 * back to local file headers (PK 03 04). Names inside file *contents*
 * never count, so a plain zip mentioning the parts is not a DOCX. */
function zipEntryNames(bytes: Uint8Array): Set<string> {
  const names = new Set<string>();
  const dec = new TextDecoder();
  const u16 = (o: number) => bytes[o] | (bytes[o + 1] << 8);
  for (let i = 0; i + 46 <= bytes.length; i++) {
    if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b) continue;
    if (bytes[i + 2] === 0x01 && bytes[i + 3] === 0x02) {
      const nameLen = u16(i + 28);
      if (i + 46 + nameLen <= bytes.length) names.add(dec.decode(bytes.subarray(i + 46, i + 46 + nameLen)));
    }
  }
  if (names.size === 0) {
    for (let i = 0; i + 30 <= bytes.length; i++) {
      if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b || bytes[i + 2] !== 0x03 || bytes[i + 3] !== 0x04) continue;
      const nameLen = u16(i + 26);
      if (nameLen > 0 && i + 30 + nameLen <= bytes.length) names.add(dec.decode(bytes.subarray(i + 30, i + 30 + nameLen)));
    }
  }
  return names;
}
/** Magic-byte sniffing: declared MIME must match actual file signature. */
export function sniffMagic(mimeType: string, bytes: Uint8Array): boolean {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  switch (mimeType) {
    case "image/jpeg": return starts(0xff, 0xd8, 0xff);
    case "image/png": return starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
    case "application/pdf": return starts(0x25, 0x50, 0x44, 0x46, 0x2d); // %PDF-
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document": {
      // DOCX is an OOXML zip: PK container alone also matches XLSX/PPTX and
      // plain zips. Require the package manifest and the Word document part
      // as actual zip entries (central directory / local headers).
      if (!starts(0x50, 0x4b, 0x03, 0x04)) return false;
      const entries = zipEntryNames(bytes);
      return entries.has("[Content_Types].xml") && entries.has("word/document.xml");
    }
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
  // Atomic quota counter + insert + audit in one statement. The counter
  // UPDATE locks the record row; a concurrent stage waits, then its WHERE
  // is rechecked against the winner's incremented reserved_bytes, so two
  // stages can never both pass the 100 MiB record quota.
  const rows = await db.query(
    `WITH quota AS (
       UPDATE collections.admin_records
       SET reserved_bytes = reserved_bytes + $5::bigint
       WHERE id = $2::uuid AND status <> 'DELETED'
         AND $5::bigint <= ${MAX_FILE_BYTES}
         AND reserved_bytes + $5::bigint <= ${MAX_RECORD_BYTES}
       RETURNING id),
     ins AS (
       INSERT INTO collections.admin_uploads
         (id, record_id, version, status, file_name, mime_type, byte_length, sha256, staging_key, actor_id, expires_at)
       SELECT $1::uuid,$2::uuid,1,'STAGED',$3,$4,$5,$6,$7,$8,$9
       WHERE EXISTS (SELECT 1 FROM quota)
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
  contentType: string | null, ifMatch: number, auditInfo?: AuditInfo,
): Promise<UploadSession> {
  if (upload.status === "COMPLETE") throw versionConflict(upload.version);
  if (upload.status === "EXPIRED" || Date.parse(upload.expiresAt) <= Date.now())
    throw new AdminError(409, "invalid_status_transition", "This upload has expired; stage it again.");
  if (contentType && contentType.split(";")[0].trim() !== upload.mimeType)
    throw unsupportedMedia("Content-Type does not match the staged file type.");
  if (bytes.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
  if (bytes.byteLength !== upload.byteLength)
    throw invalidInput("Uploaded byte length does not match the staged declaration.", { field: "byteLength" });
  if (!sniffMagic(upload.mimeType, new Uint8Array(bytes)))
    throw unsupportedMedia("File contents do not match the declared file type.");
  if (upload.status === "UPLOADED") {
    // Idempotent retry / recovery: identical bytes (checksum-verified) can
    // never overwrite anything. Different bytes are refused. If the claim
    // committed but the R2 object is missing (crash/compensation failure),
    // the identical retry re-puts it, so the upload stays completable.
    if ((await sha256Hex(bytes)) !== upload.sha256)
      throw new AdminError(409, "invalid_status_transition",
        "Upload content was already received and cannot be overwritten.");
    if (ifMatch !== upload.version && ifMatch !== upload.version - 1)
      throw versionConflict(upload.version);
    const existing = await bucket.get(upload.stagingKey).catch(() => null);
    if (!existing) await bucket.put(upload.stagingKey, bytes);
    if (auditInfo)
      await db.query(
        `INSERT INTO collections.admin_audit
           (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
         VALUES ($1,$2,$3,$4,$5::uuid,'REPLAY',$6,$7,$8::jsonb,$9::jsonb)`,
        [auditInfo.actorKind, auditInfo.actorId, auditInfo.action,
         auditInfo.targetKind ?? null, upload.recordId, auditInfo.reason,
         auditInfo.requestId,
         JSON.stringify({ uploadId: upload.id, status: upload.status, version: upload.version }),
         JSON.stringify({ uploadId: upload.id, status: upload.status, version: upload.version })]);
    return upload;
  }
  if (ifMatch !== upload.version) throw versionConflict(upload.version);
  // DB claim + audit in ONE statement, before any R2 write: only the claim
  // winner writes to R2, and the audit row can never be lost after the
  // bytes land (audit failure rolls the claim back, nothing is stored).
  const claimed = await db.query(
    `WITH upd AS (
       UPDATE collections.admin_uploads SET status = 'UPLOADED', version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND version = $2 AND status = 'STAGED' AND expires_at > now()
       RETURNING ${UPLOAD_COLUMNS}),
     aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $3,$4,$5,$6,$7::uuid,'SUCCESS',$8,$9,$10::jsonb,
         jsonb_build_object('uploadId', upd.id::text, 'status', 'UPLOADED', 'version', upd.version)
       FROM upd WHERE $3::text IS NOT NULL RETURNING id)
     SELECT upd.* FROM upd`,
    [upload.id, upload.version,
     auditInfo?.actorKind ?? null, auditInfo?.actorId ?? null, auditInfo?.action ?? null,
     auditInfo?.targetKind ?? null, upload.recordId, auditInfo?.reason ?? null,
     auditInfo?.requestId ?? null,
     auditInfo?.before === undefined ? null : JSON.stringify(auditInfo.before)]);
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
    // Compensating rollback: release the claim and record NO_EFFECT in the
    // same statement, so the client can retry content with the new version
    // and the earlier SUCCESS audit is explained. If compensation itself
    // fails, the identical-bytes replay above recovers the upload.
    await db.query(
      `WITH upd AS (
         UPDATE collections.admin_uploads SET status = 'STAGED', version = version + 1, updated_at = now()
         WHERE id = $1::uuid AND version = $2 AND status = 'UPLOADED'
         RETURNING id, version),
       aud AS (
         INSERT INTO collections.admin_audit
           (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
         SELECT $3,$4,$5,$6,$7::uuid,'NO_EFFECT','content_storage_failed',$8,NULL,
           jsonb_build_object('uploadId', upd.id::text, 'status', 'STAGED', 'version', upd.version)
         FROM upd WHERE $3::text IS NOT NULL RETURNING id)
       SELECT upd.id FROM upd`,
      [upload.id, session.version,
       auditInfo?.actorKind ?? null, auditInfo?.actorId ?? null, auditInfo?.action ?? null,
       auditInfo?.targetKind ?? null, upload.recordId,
       auditInfo?.requestId ?? null]).catch(() => []);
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
       rec AS (
         -- Atomic sequence counter on the record row: concurrent completes
         -- serialise on this UPDATE and each reads the winner's incremented
         -- counter (an aggregate sequence maximum would read the stale
         -- statement snapshot and collide on the unique constraint).
         -- reserved_bytes is unchanged: staged bytes become file bytes.
         UPDATE collections.admin_records
         SET version = version + 1, updated_at = now(),
             next_file_sequence = next_file_sequence + 1
         WHERE id = $2::uuid AND status <> 'DELETED'
           AND EXISTS (SELECT 1 FROM locked)
         RETURNING next_file_sequence - 1 AS seq),
       ins AS (
         INSERT INTO collections.admin_files
           (id, record_id, file_name, mime_type, byte_length, sha256, r2_key, rights_status, sequence)
         SELECT $4::uuid,$2::uuid,$5,$6,$7,$8,$9,'unknown',(SELECT seq FROM rec)
         WHERE EXISTS (SELECT 1 FROM rec) RETURNING id),
       upd AS (
         UPDATE collections.admin_uploads SET status = 'COMPLETE', file_id = $4::uuid,
           version = version + 1, updated_at = now()
         WHERE id = $1::uuid AND EXISTS (SELECT 1 FROM ins) RETURNING version),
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
    if (current && current.version === upload.version && current.status === "UPLOADED")
      throw new AdminError(409, "invalid_status_transition",
        "This record no longer accepts files.");
    throw versionConflict(current?.version ?? upload.version);
  }
  try { await bucket.delete(upload.stagingKey); } catch { /* staging cleanup is best-effort */ }
  return { id: upload.id, version: Number(rows[0].version), status: "COMPLETE", fileId };
}

/** Expire + delete staged partials. Bounded; safe to call opportunistically.
 * The expiry transition and the reserved_bytes decrement are one statement,
 * so only the cleanup that wins the transition releases quota, exactly once. */
export async function cleanupExpiredUploads(
  db: AdminDb, bucket: R2Like, limit = 50, recordId?: string,
): Promise<number> {
  const rows = await db.query(
    `SELECT id, staging_key AS "stagingKey" FROM collections.admin_uploads
     WHERE status IN ('STAGED','UPLOADED') AND expires_at <= now()
       AND ($2::uuid IS NULL OR record_id = $2::uuid)
     ORDER BY expires_at LIMIT $1`, [limit, recordId ?? null]);
  if (!rows.length) return 0;
  for (const row of rows) {
    try { await bucket.delete(String(row.stagingKey)); } catch { /* keep expiring others */ }
  }
  const done = await db.query(
    `WITH exp AS (
       UPDATE collections.admin_uploads
       SET status = 'EXPIRED', version = version + 1, updated_at = now()
       WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text($1::jsonb))
         AND status IN ('STAGED','UPLOADED') AND expires_at <= now()
       RETURNING record_id, byte_length),
     agg AS (SELECT record_id, sum(byte_length) AS total FROM exp GROUP BY record_id),
     dec AS (
       UPDATE collections.admin_records r
       SET reserved_bytes = GREATEST(0, r.reserved_bytes - agg.total)
       FROM agg WHERE r.id = agg.record_id RETURNING r.id)
     SELECT count(*)::int AS n FROM exp`,
    [JSON.stringify(rows.map((r) => String(r.id)))]);
  return Number(done[0]?.n ?? 0);
}
export { notFound };
export type { RecordKind };
