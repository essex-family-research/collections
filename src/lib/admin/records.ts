/**
 * Versioned Wills/Maps repository (task 3.2).
 * Schema: migrations/archive/001_admin_catalogue.sql (expand-only; production
 * migration is Michael's gate and has NOT been applied by this change).
 * Every write is version-conditional in SQL so a stale If-Match can never
 * silently overwrite. Tombstone (DELETED) revokes public/member reads because
 * every read path filters it out.
 */
import {
  decodeCursor, encodeCursor, type CatalogueRecord, type DownloadRights,
  type FileRightsStatus, type ListQuery, type MapFields, type PublicDisplayRights, type RecordKind,
  type RecordStatus, type WillFields,
} from "./contracts.ts";

export interface AdminDb {
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
}
export interface StoredRecord extends CatalogueRecord {
  publicDisplayRights: PublicDisplayRights;
  publicDisplayEvidence: string | null;
  /** Full-precision timestamptz text for cursors (JS Date truncates to ms). */
  cursorUpdatedAt?: string;
}
export interface AuditInfo {
  actorKind: string; actorId: string; action: string;
  reason: string | null; requestId: string; before?: unknown;
  /** Audit target kind when it differs from the mutated row's kind. */
  targetKind?: string;
}
export type AuditOutcome = "SUCCESS" | "DENIED" | "NO_EFFECT" | "REPLAY";
/** SQL mirror of eligibility.ts, evaluated inside the transition statement. */
export function eligibilityGuardSql(alias: string): string {
  return `${alias}.status NOT IN ('PUBLISHED','DELETED')
    AND ${alias}.download_rights <> 'PRIVATE'
    AND coalesce(${alias}.fields->>'archive','') <> ''
    AND coalesce(${alias}.fields->>'reference','') <> ''
    AND (${alias}.public_display_rights <> 'EVIDENCED'
         OR coalesce(trim(${alias}.public_display_evidence),'') <> '')
    AND (${alias}.public_display_rights = 'EVIDENCED'
         OR coalesce(trim(${alias}.public_display_evidence),'') = '')
    AND ((${alias}.kind = 'MAP' AND coalesce(${alias}.fields->>'title','') <> ''
            AND coalesce(${alias}.fields->>'place','') <> '')
         OR (${alias}.kind = 'WILL' AND coalesce(${alias}.fields->>'surname','') <> ''
            AND coalesce(${alias}.fields->>'parish','') <> ''
            AND (${alias}.fields->>'yearProved' IS NOT NULL
                 OR coalesce(${alias}.fields->>'about','') <> '')))
    AND EXISTS (SELECT 1 FROM collections.admin_files f
                WHERE f.record_id = ${alias}.id AND f.rights_status = 'allowed')
    AND NOT EXISTS (SELECT 1 FROM collections.admin_files f
                WHERE f.record_id = ${alias}.id AND f.rights_status <> 'allowed')
    AND NOT EXISTS (SELECT 1 FROM collections.admin_records d
                WHERE d.kind = ${alias}.kind AND d.id <> ${alias}.id
                  AND d.status = 'PUBLISHED'
                  AND d.fields->>'archive' = ${alias}.fields->>'archive'
                  AND d.fields->>'reference' = ${alias}.fields->>'reference')`;
}
export interface StoredFile {
  id: string; recordId: string; fileName: string; mimeType: string;
  byteLength: number; sha256: string; r2Key: string;
  rightsStatus: FileRightsStatus; rightsEvidence: string | null; sequence: number;
}

const COLUMNS = `id, kind, status, version, fields,
  download_rights AS "downloadRights",
  public_display_rights AS "publicDisplayRights",
  public_display_evidence AS "publicDisplayEvidence",
  updated_at AS "updatedAt", r.updated_at::text AS "updatedAtRaw",
  COALESCE((SELECT array_agg(f.id ORDER BY f.sequence, f.created_at, f.id)
            FROM collections.admin_files f WHERE f.record_id = r.id), '{}') AS "fileIds"`;

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}
export function rowToRecord(row: Record<string, unknown>): StoredRecord {
  const fields = typeof row.fields === "string" ? JSON.parse(row.fields) : row.fields;
  return {
    id: String(row.id), kind: row.kind as RecordKind, status: row.status as RecordStatus,
    version: Number(row.version), fields: fields as WillFields | MapFields,
    downloadRights: row.downloadRights as DownloadRights,
    publicDisplayRights: (row.publicDisplayRights as PublicDisplayRights) ?? "UNKNOWN",
    publicDisplayEvidence: (row.publicDisplayEvidence as string | null) ?? null,
    fileIds: Array.isArray(row.fileIds) ? row.fileIds.map(String) : [],
    updatedAt: iso(row.updatedAt),
    cursorUpdatedAt: typeof row.updatedAtRaw === "string" ? row.updatedAtRaw : iso(row.updatedAt),
  };
}
export function toCatalogueRecord(record: StoredRecord): CatalogueRecord {
  const { publicDisplayRights: _p, publicDisplayEvidence: _e, cursorUpdatedAt: _c, ...rest } = record;
  return rest;
}
/** Admin detail projection: catalogue record + display rights + asset descriptors (no R2 keys). */
export function toAdminRecord(record: StoredRecord, files: StoredFile[]) {
  return {
    ...toCatalogueRecord(record),
    publicDisplayRights: record.publicDisplayRights,
    publicDisplayEvidence: record.publicDisplayEvidence,
    assets: files.map((f) => ({
      id: f.id, fileName: f.fileName, mimeType: f.mimeType, byteLength: f.byteLength,
      sha256: f.sha256, sequence: f.sequence, rightsStatus: f.rightsStatus,
      rightsEvidence: f.rightsEvidence ?? null,
    })),
  };
}

export async function getRecord(db: AdminDb, kind: RecordKind, id: string): Promise<StoredRecord | null> {
  const rows = await db.query(
    `SELECT ${COLUMNS} FROM collections.admin_records r WHERE r.kind = $1 AND r.id = $2::uuid`,
    [kind, id]);
  return rows.length ? rowToRecord(rows[0]) : null;
}

export interface RecordPage { items: StoredRecord[]; nextCursor: string | null }
export async function listRecords(
  db: AdminDb, kind: RecordKind, query: ListQuery, publishedOnly: boolean,
): Promise<RecordPage> {
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  const params: unknown[] = [kind];
  const where = ["r.kind = $1"];
  // Guest metadata never includes PRIVATE records, even if published.
  if (publishedOnly) where.push("r.status = 'PUBLISHED'", "r.download_rights <> 'PRIVATE'");
  else if (query.status !== "ALL") { params.push(query.status); where.push(`r.status = $${params.length}`); }
  else where.push("r.status <> 'DELETED'");
  if (query.q) {
    params.push(`%${query.q.replace(/[\\%_]/g, "\\$&")}%`);
    const n = params.length;
    if (publishedOnly) {
      // Guest search matches public DTO fields only: 'about' (admin notes)
      // and any non-DTO field must never be probeable through q.
      const keys = kind === "WILL"
        ? ["surname", "firstName", "occupation", "yearProved", "parish", "county", "archive", "reference"]
        : ["title", "date", "place", "archive", "reference", "collection", "rights"];
      where.push(`(${keys.map((k) => `coalesce(r.fields->>'${k}','') ILIKE $${n} ESCAPE '\\'`).join(" OR ")})`);
    } else {
      where.push(`r.fields::text ILIKE $${n} ESCAPE '\\'`);
    }
  }
  if (cursor) {
    params.push(cursor.updatedAt, cursor.id);
    where.push(`(r.updated_at, r.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(query.limit + 1);
  const rows = await db.query(
    `SELECT ${COLUMNS} FROM collections.admin_records r WHERE ${where.join(" AND ")}
     ORDER BY r.updated_at DESC, r.id DESC LIMIT $${params.length}`, params);
  const items = rows.slice(0, query.limit).map(rowToRecord);
  const last = items.at(-1);
  return {
    items,
    nextCursor: rows.length > query.limit && last
      ? encodeCursor(last.cursorUpdatedAt ?? last.updatedAt, last.id) : null,
  };
}

export async function createRecord(
  db: AdminDb, id: string, kind: RecordKind,
  fields: WillFields | MapFields, downloadRights: DownloadRights,
  auditInfo?: AuditInfo,
): Promise<StoredRecord> {
  const returning = `id, kind, status, version, fields,
       download_rights AS "downloadRights",
       public_display_rights AS "publicDisplayRights",
       public_display_evidence AS "publicDisplayEvidence",
       updated_at AS "updatedAt", updated_at::text AS "updatedAtRaw", '{}'::uuid[] AS "fileIds"`;
  if (!auditInfo) {
    const rows = await db.query(
      `INSERT INTO collections.admin_records (id, kind, status, version, fields, download_rights)
       VALUES ($1::uuid, $2, 'DRAFT', 1, $3::jsonb, $4) RETURNING ${returning}`,
      [id, kind, JSON.stringify(fields), downloadRights]);
    return rowToRecord(rows[0]);
  }
  // Mutation + audit in one statement: an audit failure rolls the create back.
  const rows = await db.query(
    `WITH ins AS (
       INSERT INTO collections.admin_records (id, kind, status, version, fields, download_rights)
       VALUES ($1::uuid, $2, 'DRAFT', 1, $3::jsonb, $4) RETURNING ${returning}),
     aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $5,$6,$7,$2,ins.id,'SUCCESS',$8,$9,$10::jsonb,to_jsonb(ins) FROM ins RETURNING id)
     SELECT ins.* FROM ins`,
    [id, kind, JSON.stringify(fields), downloadRights, auditInfo.actorKind, auditInfo.actorId,
     auditInfo.action, auditInfo.reason, auditInfo.requestId,
     auditInfo.before === undefined ? null : JSON.stringify(auditInfo.before)]);
  return rowToRecord(rows[0]);
}

export interface RecordPatch {
  fields?: Partial<WillFields> | Partial<MapFields>;
  downloadRights?: DownloadRights;
  publicDisplayRights?: PublicDisplayRights;
  publicDisplayEvidence?: string | null;
}
/** Returns null when the version no longer matches (stale If-Match). */
export async function updateRecord(
  db: AdminDb, current: StoredRecord, patch: RecordPatch,
  auditInfo?: AuditInfo, fileIds?: string[],
): Promise<StoredRecord | null> {
  const fields = { ...(current.fields as object), ...(patch.fields ?? {}) };
  const params: unknown[] = [current.id, current.version, JSON.stringify(fields),
     patch.downloadRights ?? current.downloadRights,
     patch.publicDisplayRights ?? current.publicDisplayRights,
     patch.publicDisplayEvidence !== undefined ? patch.publicDisplayEvidence : current.publicDisplayEvidence];
  let sql = `WITH upd AS (
     UPDATE collections.admin_records SET
       fields = $3::jsonb, download_rights = $4,
       public_display_rights = $5, public_display_evidence = $6,
       version = version + 1, updated_at = now()
     WHERE id = $1::uuid AND version = $2 AND status <> 'DELETED'
     RETURNING *)`;
  if (fileIds) {
    // Swap-safe: (record_id, sequence) is a DEFERRABLE INITIALLY DEFERRED
    // unique constraint (migration), so a reorder that swaps two sequences
    // is checked at commit, not per row mid-UPDATE.
    params.push(JSON.stringify(fileIds));
    sql += `, reorder AS (
       UPDATE collections.admin_files f SET sequence = ord.pos - 1
       FROM jsonb_array_elements_text($${params.length}::jsonb) WITH ORDINALITY AS ord(file_id, pos)
       WHERE f.id = ord.file_id::uuid AND f.record_id = $1::uuid
         AND EXISTS (SELECT 1 FROM upd) RETURNING f.id)`;
  }
  if (auditInfo) {
    params.push(auditInfo.actorKind, auditInfo.actorId, auditInfo.action, auditInfo.reason,
      auditInfo.requestId, JSON.stringify(auditInfo.before ?? current));
    const n = params.length;
    sql += `, aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $${n-5},$${n-4},$${n-3},$${n+1},upd.id,'SUCCESS',$${n-2},$${n-1},$${n}::jsonb,to_jsonb(upd)
       FROM upd RETURNING id)`;
    params.push(current.kind);
  }
  sql += ` SELECT id FROM upd`;
  const rows = await db.query(sql, params);
  if (!rows.length) return null;
  return getRecord(db, current.kind, current.id);
}

/** Status transition, version-conditional. Null = stale version / guard held. */
export async function transitionRecord(
  db: AdminDb, current: StoredRecord, status: RecordStatus,
  auditInfo?: AuditInfo, opts: { requireEligible?: boolean } = {},
): Promise<StoredRecord | null> {
  const params: unknown[] = [current.id, current.version, status];
  let sql = `WITH upd AS (
     UPDATE collections.admin_records r SET
       status = $3, version = version + 1, updated_at = now(),
       deleted_at = CASE WHEN $3 = 'DELETED' THEN now() ELSE deleted_at END
     WHERE r.id = $1::uuid AND r.version = $2
       ${opts.requireEligible ? `AND ${eligibilityGuardSql("r")}` : ""}
     RETURNING r.*)`;
  if (auditInfo) {
    params.push(auditInfo.actorKind, auditInfo.actorId, auditInfo.action, auditInfo.reason,
      auditInfo.requestId, JSON.stringify(auditInfo.before ?? current), current.kind);
    const n = params.length;
    sql += `, aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $${n-6},$${n-5},$${n-4},$${n},upd.id,'SUCCESS',$${n-3},$${n-2},$${n-1}::jsonb,to_jsonb(upd)
       FROM upd RETURNING id)`;
  }
  sql += ` SELECT id FROM upd`;
  const rows = await db.query(sql, params);
  if (!rows.length) return null;
  return getRecord(db, current.kind, current.id);
}

function rowToFile(r: Record<string, unknown>): StoredFile {
  return {
    id: String(r.id), recordId: String(r.recordId), fileName: String(r.fileName),
    mimeType: String(r.mimeType), byteLength: Number(r.byteLength), sha256: String(r.sha256),
    r2Key: String(r.r2Key), rightsStatus: r.rightsStatus as StoredFile["rightsStatus"],
    rightsEvidence: (r.rightsEvidence as string | null) ?? null,
    sequence: Number(r.sequence),
  };
}
export async function filesForRecord(db: AdminDb, recordId: string): Promise<StoredFile[]> {
  const rows = await db.query(
    `SELECT id, record_id AS "recordId", file_name AS "fileName", mime_type AS "mimeType",
       byte_length AS "byteLength", sha256, r2_key AS "r2Key",
       rights_status AS "rightsStatus", rights_evidence AS "rightsEvidence", sequence
     FROM collections.admin_files WHERE record_id = $1::uuid
     ORDER BY sequence, created_at, id`, [recordId]);
  return rows.map(rowToFile);
}
export interface FileRightsResult {
  id: string; recordId: string; rightsStatus: FileRightsStatus;
  rightsEvidence: string | null; recordVersion: number;
}
/**
 * Set one file's rights_status with evidence + audit, atomically with the
 * record version bump (If-Match). Uploaded files start 'unknown' and block
 * eligibility until this records 'allowed' with evidence. A published
 * record's file cannot be downgraded here (unpublish first), so a live
 * record never silently loses its rights basis. Null = stale version /
 * published-downgrade guard / file not on this record.
 */
export async function updateFileRights(
  db: AdminDb, record: StoredRecord, fileId: string,
  rightsStatus: FileRightsStatus, rightsEvidence: string | null,
  auditInfo: AuditInfo,
): Promise<FileRightsResult | null> {
  const rows = await db.query(
    `WITH rec AS (
       UPDATE collections.admin_records SET version = version + 1, updated_at = now()
       WHERE id = $1::uuid AND version = $2 AND status <> 'DELETED'
         AND ($4 = 'allowed' OR status <> 'PUBLISHED')
       RETURNING id, version),
     upd AS (
       UPDATE collections.admin_files
       SET rights_status = $4, rights_evidence = $5,
           rights_actor_id = $7, rights_updated_at = now()
       WHERE id = $3::uuid AND record_id = $1::uuid
         AND EXISTS (SELECT 1 FROM rec)
       RETURNING id, record_id AS "recordId", rights_status AS "rightsStatus",
         rights_evidence AS "rightsEvidence"),
     aud AS (
       INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
       SELECT $6,$7,$8,$9,$1::uuid,'SUCCESS',$10,$11,$12::jsonb,
         jsonb_build_object('fileId', upd.id::text, 'rightsStatus', upd."rightsStatus",
           'rightsEvidence', upd."rightsEvidence")
       FROM upd RETURNING id)
     SELECT upd.id, upd."recordId", upd."rightsStatus", upd."rightsEvidence",
       rec.version AS "recordVersion" FROM upd, rec`,
    [record.id, record.version, fileId, rightsStatus, rightsEvidence,
     auditInfo.actorKind, auditInfo.actorId, auditInfo.action, record.kind,
     auditInfo.reason, auditInfo.requestId,
     auditInfo.before === undefined ? null : JSON.stringify(auditInfo.before)]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    id: String(r.id), recordId: String(r.recordId),
    rightsStatus: r.rightsStatus as FileRightsStatus,
    rightsEvidence: (r.rightsEvidence as string | null) ?? null,
    recordVersion: Number(r.recordVersion),
  };
}
export async function recordFileBytes(db: AdminDb, recordId: string): Promise<number> {
  const rows = await db.query(
    `SELECT COALESCE(sum(byte_length),0)::bigint AS total FROM collections.admin_files WHERE record_id = $1::uuid`,
    [recordId]);
  return Number(rows[0]?.total ?? 0);
}
/** Another published record of same kind sharing archive+reference (duplicate signal). */
export async function hasPublishedDuplicate(db: AdminDb, record: StoredRecord): Promise<boolean> {
  const f = record.fields as { archive?: string | null; reference?: string | null };
  if (!f.archive || !f.reference) return false;
  const rows = await db.query(
    `SELECT 1 FROM collections.admin_records
     WHERE kind = $1 AND id <> $2::uuid AND status = 'PUBLISHED'
       AND fields->>'archive' = $3 AND fields->>'reference' = $4 LIMIT 1`,
    [record.kind, record.id, f.archive, f.reference]);
  return rows.length > 0;
}
/** Any live record of same kind sharing archive+reference (create duplicate). */
export async function hasDuplicateRecord(
  db: AdminDb, kind: RecordKind,
  fields: { archive?: string | null; reference?: string | null }, excludeId?: string,
): Promise<boolean> {
  if (!fields.archive || !fields.reference) return false;
  const rows = await db.query(
    `SELECT 1 FROM collections.admin_records
     WHERE kind = $1 AND status <> 'DELETED'
       AND ($2::uuid IS NULL OR id <> $2::uuid)
       AND fields->>'archive' = $3 AND fields->>'reference' = $4 LIMIT 1`,
    [kind, excludeId ?? null, fields.archive, fields.reference]);
  return rows.length > 0;
}
export async function filesByIds(db: AdminDb, ids: string[]): Promise<StoredFile[]> {
  if (!ids.length) return [];
  const rows = await db.query(
    `SELECT id, record_id AS "recordId", file_name AS "fileName", mime_type AS "mimeType",
       byte_length AS "byteLength", sha256, r2_key AS "r2Key",
       rights_status AS "rightsStatus", rights_evidence AS "rightsEvidence", sequence
     FROM collections.admin_files
     WHERE id IN (SELECT value::uuid FROM jsonb_array_elements_text($1::jsonb))`,
    [JSON.stringify(ids)]);
  return rows.map(rowToFile);
}
export async function catalogueStats(db: AdminDb): Promise<{ wills: number; maps: number }> {
  const rows = await db.query(
    `SELECT kind, count(*)::int AS n FROM collections.admin_records
     WHERE status <> 'DELETED' GROUP BY kind`, []);
  const byKind = new Map(rows.map((r) => [String(r.kind), Number(r.n)]));
  return { wills: byKind.get("WILL") ?? 0, maps: byKind.get("MAP") ?? 0 };
}
export async function exportRecords(
  db: AdminDb, kind: RecordKind, maxRows: number, status = "ALL",
): Promise<StoredRecord[]> {
  const rows = status === "ALL"
    ? await db.query(
      `SELECT ${COLUMNS} FROM collections.admin_records r
       WHERE r.kind = $1 AND r.status <> 'DELETED'
       ORDER BY r.updated_at DESC, r.id DESC LIMIT $2`, [kind, maxRows + 1])
    : await db.query(
      `SELECT ${COLUMNS} FROM collections.admin_records r
       WHERE r.kind = $1 AND r.status = $3
       ORDER BY r.updated_at DESC, r.id DESC LIMIT $2`, [kind, maxRows + 1, status]);
  return rows.map(rowToRecord);
}

export interface IdempotentResult { status: number; body: unknown; etag: string | null; payloadHash: string }
export async function findIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string,
): Promise<IdempotentResult | null> {
  const rows = await db.query(
    `SELECT response_status AS status, response_body AS body, response_etag AS etag,
       payload_hash AS "payloadHash"
     FROM collections.admin_idempotency
     WHERE actor_id = $1 AND method = $2 AND path = $3 AND idempotency_key = $4::uuid
       AND state = 'COMPLETE' AND expires_at > now()`, [actorId, method, path, key]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    status: Number(r.status),
    body: typeof r.body === "string" ? JSON.parse(r.body) : r.body,
    etag: (r.etag as string | null) ?? null, payloadHash: String(r.payloadHash),
  };
}
export type IdempotencyReservation =
  | { kind: "reserved" }
  | { kind: "replay"; result: IdempotentResult }
  | { kind: "pending" }
  | { kind: "conflict" };
/** PENDING lease: if the process dies between mutation commit and
 * completion, the reservation expires after this lease and a same-key
 * retry may take over (mutations carry their own duplicate/version/status
 * guards). COMPLETE results are retained for one day. */
export const IDEMPOTENCY_PENDING_LEASE = "5 minutes";
/**
 * Atomic reservation BEFORE the mutation runs: concurrent same-key requests
 * cannot both execute. An expired reservation is taken over in the same
 * statement; a live PENDING reservation reports pending (caller 409s).
 */
export async function reserveIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string, hash: string,
): Promise<IdempotencyReservation> {
  const rows = await db.query(
    `INSERT INTO collections.admin_idempotency
       (actor_id, method, path, idempotency_key, payload_hash, state, response_status, response_body, response_etag, expires_at)
     VALUES ($1,$2,$3,$4::uuid,$5,'PENDING',NULL,NULL,NULL, now() + interval '5 minutes')
     ON CONFLICT (actor_id, method, path, idempotency_key) DO UPDATE
       SET payload_hash = EXCLUDED.payload_hash, state = 'PENDING',
           response_status = NULL, response_body = NULL, response_etag = NULL,
           expires_at = now() + interval '5 minutes', created_at = now()
       WHERE collections.admin_idempotency.expires_at <= now()
     RETURNING actor_id`,
    [actorId, method, path, key, hash]);
  if (rows.length) return { kind: "reserved" };
  const existing = await db.query(
    `SELECT state, response_status AS status, response_body AS body,
       response_etag AS etag, payload_hash AS "payloadHash"
     FROM collections.admin_idempotency
     WHERE actor_id = $1 AND method = $2 AND path = $3 AND idempotency_key = $4::uuid`,
    [actorId, method, path, key]);
  if (!existing.length) return { kind: "pending" };
  const r = existing[0];
  if (String(r.payloadHash) !== hash) return { kind: "conflict" };
  if (r.state === "COMPLETE") return { kind: "replay", result: {
    status: Number(r.status),
    body: typeof r.body === "string" ? JSON.parse(r.body) : r.body,
    etag: (r.etag as string | null) ?? null, payloadHash: String(r.payloadHash),
  } };
  return { kind: "pending" };
}
export async function completeIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string,
  hash: string, status: number, body: unknown, etag: string | null,
): Promise<void> {
  const rows = await db.query(
    `UPDATE collections.admin_idempotency
     SET state = 'COMPLETE', response_status = $6, response_body = $7::jsonb, response_etag = $8,
         expires_at = now() + interval '1 day'
     WHERE actor_id = $1 AND method = $2 AND path = $3 AND idempotency_key = $4::uuid
       AND payload_hash = $5 AND state = 'PENDING'
     RETURNING actor_id`,
    [actorId, method, path, key, hash, status, JSON.stringify(body), etag]);
  if (!rows.length) throw new Error("idempotency reservation lost");
}
export async function releaseIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string, hash: string,
): Promise<void> {
  await db.query(
    `DELETE FROM collections.admin_idempotency
     WHERE actor_id = $1 AND method = $2 AND path = $3 AND idempotency_key = $4::uuid
       AND payload_hash = $5 AND state = 'PENDING'`,
    [actorId, method, path, key, hash]);
}
export async function storeIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string,
  hash: string, status: number, body: unknown, etag: string | null,
): Promise<void> {
  await db.query(
    `INSERT INTO collections.admin_idempotency
       (actor_id, method, path, idempotency_key, payload_hash, state, response_status, response_body, response_etag)
     VALUES ($1,$2,$3,$4::uuid,$5,'COMPLETE',$6,$7::jsonb,$8)
     ON CONFLICT (actor_id, method, path, idempotency_key) DO NOTHING`,
    [actorId, method, path, key, hash, status, JSON.stringify(body), etag]);
}
/**
 * Audit insert. Failures are NOT swallowed: they propagate so the caller
 * fails closed (503). Mutation paths pass AuditInfo into the mutation
 * statement itself, so audit failure rolls the mutation back atomically.
 */
export async function audit(
  db: AdminDb, actorKind: string, actorId: string, action: string,
  targetKind: string | null, targetId: string | null,
  outcome: AuditOutcome, reason: string | null, requestId: string,
  before?: unknown, after?: unknown,
): Promise<void> {
  await db.query(
    `INSERT INTO collections.admin_audit
       (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id, before_state, after_state)
     VALUES ($1,$2,$3,$4,$5::uuid,$6,$7,$8,$9::jsonb,$10::jsonb)`,
    [actorKind, actorId, action, targetKind, targetId, outcome, reason, requestId,
     before === undefined ? null : JSON.stringify(before),
     after === undefined ? null : JSON.stringify(after)]);
}
