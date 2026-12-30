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
  type ListQuery, type MapFields, type PublicDisplayRights, type RecordKind,
  type RecordStatus, type WillFields,
} from "./contracts.ts";

export interface AdminDb {
  query: (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
}
export interface StoredRecord extends CatalogueRecord {
  publicDisplayRights: PublicDisplayRights;
  publicDisplayEvidence: string | null;
}
export interface StoredFile {
  id: string; recordId: string; fileName: string; mimeType: string;
  byteLength: number; sha256: string; r2Key: string;
  rightsStatus: "allowed" | "restricted" | "unknown"; sequence: number;
}

const COLUMNS = `id, kind, status, version, fields,
  download_rights AS "downloadRights",
  public_display_rights AS "publicDisplayRights",
  public_display_evidence AS "publicDisplayEvidence",
  updated_at AS "updatedAt",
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
  };
}
export function toCatalogueRecord(record: StoredRecord): CatalogueRecord {
  const { publicDisplayRights: _p, publicDisplayEvidence: _e, ...rest } = record;
  return rest;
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
  if (publishedOnly) where.push("r.status = 'PUBLISHED'");
  else if (query.status !== "ALL") { params.push(query.status); where.push(`r.status = $${params.length}`); }
  else where.push("r.status <> 'DELETED'");
  if (query.q) {
    params.push(`%${query.q.replace(/[\\%_]/g, "\\$&")}%`);
    where.push(`r.fields::text ILIKE $${params.length} ESCAPE '\\'`);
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
    nextCursor: rows.length > query.limit && last ? encodeCursor(last.updatedAt, last.id) : null,
  };
}

export async function createRecord(
  db: AdminDb, id: string, kind: RecordKind,
  fields: WillFields | MapFields, downloadRights: DownloadRights,
): Promise<StoredRecord> {
  const rows = await db.query(
    `INSERT INTO collections.admin_records (id, kind, status, version, fields, download_rights)
     VALUES ($1::uuid, $2, 'DRAFT', 1, $3::jsonb, $4)
     RETURNING id, kind, status, version, fields,
       download_rights AS "downloadRights",
       public_display_rights AS "publicDisplayRights",
       public_display_evidence AS "publicDisplayEvidence",
       updated_at AS "updatedAt", '{}'::uuid[] AS "fileIds"`,
    [id, kind, JSON.stringify(fields), downloadRights]);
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
): Promise<StoredRecord | null> {
  const fields = { ...(current.fields as object), ...(patch.fields ?? {}) };
  const rows = await db.query(
    `UPDATE collections.admin_records SET
       fields = $3::jsonb,
       download_rights = $4,
       public_display_rights = $5,
       public_display_evidence = $6,
       version = version + 1, updated_at = now()
     WHERE id = $1::uuid AND version = $2 AND status <> 'DELETED'
     RETURNING id`,
    [current.id, current.version, JSON.stringify(fields),
     patch.downloadRights ?? current.downloadRights,
     patch.publicDisplayRights ?? current.publicDisplayRights,
     patch.publicDisplayEvidence !== undefined ? patch.publicDisplayEvidence : current.publicDisplayEvidence]);
  if (!rows.length) return null;
  return getRecord(db, current.kind, current.id);
}

/** Status transition, version-conditional. Null = stale version. */
export async function transitionRecord(
  db: AdminDb, current: StoredRecord, status: RecordStatus,
): Promise<StoredRecord | null> {
  const rows = await db.query(
    `UPDATE collections.admin_records SET
       status = $3, version = version + 1, updated_at = now(),
       deleted_at = CASE WHEN $3 = 'DELETED' THEN now() ELSE deleted_at END
     WHERE id = $1::uuid AND version = $2
     RETURNING id`,
    [current.id, current.version, status]);
  if (!rows.length) return null;
  return getRecord(db, current.kind, current.id);
}

export async function filesForRecord(db: AdminDb, recordId: string): Promise<StoredFile[]> {
  const rows = await db.query(
    `SELECT id, record_id AS "recordId", file_name AS "fileName", mime_type AS "mimeType",
       byte_length AS "byteLength", sha256, r2_key AS "r2Key",
       rights_status AS "rightsStatus", sequence
     FROM collections.admin_files WHERE record_id = $1::uuid
     ORDER BY sequence, created_at, id`, [recordId]);
  return rows.map((r) => ({
    id: String(r.id), recordId: String(r.recordId), fileName: String(r.fileName),
    mimeType: String(r.mimeType), byteLength: Number(r.byteLength), sha256: String(r.sha256),
    r2Key: String(r.r2Key), rightsStatus: r.rightsStatus as StoredFile["rightsStatus"],
    sequence: Number(r.sequence),
  }));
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
export async function catalogueStats(db: AdminDb): Promise<{ wills: number; maps: number }> {
  const rows = await db.query(
    `SELECT kind, count(*)::int AS n FROM collections.admin_records
     WHERE status <> 'DELETED' GROUP BY kind`, []);
  const byKind = new Map(rows.map((r) => [String(r.kind), Number(r.n)]));
  return { wills: byKind.get("WILL") ?? 0, maps: byKind.get("MAP") ?? 0 };
}
export async function exportRecords(db: AdminDb, kind: RecordKind, maxRows: number): Promise<StoredRecord[]> {
  const rows = await db.query(
    `SELECT ${COLUMNS} FROM collections.admin_records r
     WHERE r.kind = $1 AND r.status <> 'DELETED'
     ORDER BY r.updated_at DESC, r.id DESC LIMIT $2`, [kind, maxRows + 1]);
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
       AND expires_at > now()`, [actorId, method, path, key]);
  if (!rows.length) return null;
  const r = rows[0];
  return {
    status: Number(r.status),
    body: typeof r.body === "string" ? JSON.parse(r.body) : r.body,
    etag: (r.etag as string | null) ?? null, payloadHash: String(r.payloadHash),
  };
}
export async function storeIdempotent(
  db: AdminDb, actorId: string, method: string, path: string, key: string,
  hash: string, status: number, body: unknown, etag: string | null,
): Promise<void> {
  await db.query(
    `INSERT INTO collections.admin_idempotency
       (actor_id, method, path, idempotency_key, payload_hash, response_status, response_body, response_etag)
     VALUES ($1,$2,$3,$4::uuid,$5,$6,$7::jsonb,$8)
     ON CONFLICT (actor_id, method, path, idempotency_key) DO NOTHING`,
    [actorId, method, path, key, hash, status, JSON.stringify(body), etag]);
}
export async function audit(
  db: AdminDb, actorKind: string, actorId: string, action: string,
  targetKind: string | null, targetId: string | null,
  outcome: "SUCCESS" | "DENIED", reason: string | null, requestId: string,
): Promise<void> {
  try {
    await db.query(
      `INSERT INTO collections.admin_audit
         (actor_kind, actor_id, action, target_kind, target_id, outcome, reason, request_id)
       VALUES ($1,$2,$3,$4,$5::uuid,$6,$7,$8)`,
      [actorKind, actorId, action, targetKind, targetId, outcome, reason, requestId]);
  } catch { /* audit must never turn a completed mutation into a false failure */ }
}
