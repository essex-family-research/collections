/**
 * Contract v1 DTOs, validators and error mapping (task 3.1).
 * Frozen at platform commit d070aa4
 * (openspec/changes/plan-admin-v26-parallel-delivery + fixtures/v1/collections.json).
 * Erasable TypeScript only: unit tests import this file via node type-stripping.
 */

export type RecordKind = "WILL" | "MAP";
export type RecordStatus = "DRAFT" | "NEEDS_REVIEW" | "PUBLISHED" | "UNPUBLISHED" | "DELETED";
export type DownloadRights = "MEMBERS_DOWNLOAD" | "VIEW_ONLY" | "PRIVATE";
export type PublicDisplayRights = "EVIDENCED" | "UNKNOWN" | "RESTRICTED";
export type AdminAction =
  | "CATALOGUE_READ" | "CATALOGUE_WRITE" | "CATALOGUE_PUBLISH" | "CATALOGUE_UPLOAD"
  | "CATALOGUE_EXPORT" | "ELIGIBILITY_EVALUATE" | "DECISION_APPLY" | "STATS_READ";
export const ADMIN_ACTIONS: readonly AdminAction[] = [
  "CATALOGUE_READ", "CATALOGUE_WRITE", "CATALOGUE_PUBLISH", "CATALOGUE_UPLOAD",
  "CATALOGUE_EXPORT", "ELIGIBILITY_EVALUATE", "DECISION_APPLY", "STATS_READ",
];

export interface WillFields {
  surname: string; firstName: string | null; occupation: string | null;
  yearProved: number | null; parish: string | null; county: string | null;
  archive: string | null; reference: string | null; about: string | null;
}
export interface MapFields {
  title: string; date: string | null; place: string | null; archive: string | null;
  reference: string | null; collection: string | null; rights: string | null; about: string | null;
}
export interface CatalogueRecord {
  id: string; kind: RecordKind; status: RecordStatus; version: number;
  fields: WillFields | MapFields; downloadRights: DownloadRights;
  fileIds: string[]; updatedAt: string;
}
export interface PublicWill {
  id: string; kind: "WILL"; surname: string; firstName: string | null;
  occupation: string | null; yearProved: number | null; parish: string | null;
  county: string | null; archive: string | null; reference: string | null; status: "PUBLISHED";
}
export interface PublicMap {
  id: string; kind: "MAP"; title: string; date: string | null; place: string | null;
  archive: string | null; reference: string | null; collection: string | null;
  rights: string | null; status: "PUBLISHED";
  /** BLURRED only with evidenced public-display rights; otherwise placeholder. */
  preview: "BLURRED" | "PLACEHOLDER";
  fileName: string | null; downloadRights: DownloadRights;
}

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_RECORD_BYTES = 100 * 1024 * 1024;
export const UPLOAD_MIME_TYPES = [
  "image/jpeg", "image/png", "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;
export const LIST_DEFAULT_LIMIT = 20;
export const LIST_MAX_LIMIT = 100;
export const EXPORT_MAX_ROWS = 10000;
export const RETRY_AFTER_SECONDS = 30;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export class AdminError extends Error {
  status: number; code: string; details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}
export const badRequest = (m = "Malformed request.") => new AdminError(400, "malformed_request", m);
export const unauthenticated = (m = "Sign-in is required.") => new AdminError(401, "unauthenticated", m);
export const forbidden = (m = "You do not have permission for this action.") => new AdminError(403, "forbidden", m);
export const notFound = (m = "Not found.") => new AdminError(404, "not_found", m);
export const versionConflict = (currentVersion: number) =>
  new AdminError(409, "version_conflict", "The record changed; reload and retry.", { currentVersion });
export const idempotencyConflict = () =>
  new AdminError(409, "idempotency_conflict", "This Idempotency-Key was already used with a different payload.");
export const invalidTransition = (m: string) => new AdminError(409, "invalid_status_transition", m);
export const duplicateRecord = (m = "A record with this archive and reference already exists.") =>
  new AdminError(409, "duplicate_record", m);
export const payloadTooLarge = (m = "File exceeds the 25 MiB limit.") => new AdminError(413, "payload_too_large", m);
export const unsupportedMedia = (m = "Only JPG, PNG, PDF and DOCX files are accepted.") =>
  new AdminError(415, "unsupported_media_type", m);
export const invalidInput = (m: string, details?: Record<string, unknown>) =>
  new AdminError(422, "invalid_input", m, details);
export const preconditionRequired = () =>
  new AdminError(428, "precondition_required", "If-Match with the current version is required.");
export const rateLimited = () => new AdminError(429, "rate_limited", "Too many requests. Please try again shortly.");
export const dependencyUnavailable = (m = "A required service is temporarily unavailable.") =>
  new AdminError(503, "dependency_unavailable", m);

export function requestIdOf(request: Request): string {
  const supplied = request.headers.get("x-request-id");
  if (supplied && /^[A-Za-z0-9._-]{1,128}$/.test(supplied)) return supplied;
  return crypto.randomUUID();
}
const jsonHeaders = (extra: Record<string, string> = {}) => ({
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  ...extra,
});
export function etagOf(version: number): string { return `"v${version}"`; }
export function dataResponse(data: unknown, status = 200, version?: number): Response {
  return new Response(JSON.stringify({ data }), {
    status, headers: jsonHeaders(version ? { ETag: etagOf(version) } : {}),
  });
}
export function listResponse(items: unknown[], nextCursor: string | null): Response {
  return new Response(JSON.stringify({ items, nextCursor }), { headers: jsonHeaders() });
}
export function errorResponse(error: unknown, requestId: string): Response {
  const e = error instanceof AdminError ? error : dependencyUnavailable();
  const body: Record<string, unknown> = { error: { code: e.code, message: e.message }, requestId };
  if (e.details) (body.error as Record<string, unknown>).details = e.details;
  return new Response(JSON.stringify(body), {
    status: e.status,
    headers: jsonHeaders(e.status === 429 ? { "Retry-After": String(RETRY_AFTER_SECONDS) } : {}),
  });
}

/** Hard cap on Admin JSON bodies: field/fileIds payloads are a few KiB. */
export const MAX_JSON_BYTES = 128 * 1024;
export async function parseJsonBody(request: Request): Promise<Record<string, unknown>> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (!Number.isSafeInteger(n) || n < 0) throw badRequest("Content-Length is invalid.");
    if (n > MAX_JSON_BYTES) throw payloadTooLarge("Request body is too large.");
  }
  let text = "";
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BYTES) {
        await reader.cancel().catch(() => {});
        throw payloadTooLarge("Request body is too large.");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw badRequest("Request body must be valid JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw badRequest("Request body must be a JSON object.");
  return value as Record<string, unknown>;
}
export function optionalReason(body: Record<string, unknown>): string | null {
  if (body.reason === undefined || body.reason === null) return null;
  if (typeof body.reason !== "string" || body.reason.length > 500)
    throw invalidInput("reason must be a string of at most 500 characters.", { field: "reason" });
  return body.reason.trim() || null;
}

const control = /[\u0000-\u001f\u007f]/;
function cleanString(value: unknown, field: string, max: number, required: boolean): string | null {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    if (required) throw invalidInput(`${field} is required.`, { field });
    return null;
  }
  if (typeof value !== "string") throw invalidInput(`${field} must be a string.`, { field });
  const clean = value.trim();
  if (clean.length > max || control.test(clean))
    throw invalidInput(`${field} must be at most ${max} characters.`, { field });
  return clean;
}
function rejectUnknown(input: Record<string, unknown>, allowed: readonly string[]) {
  for (const key of Object.keys(input))
    if (!allowed.includes(key)) throw invalidInput(`Unknown field: ${key}.`, { field: key });
}
const WILL_KEYS = ["surname", "firstName", "occupation", "yearProved", "parish", "county", "archive", "reference", "about"] as const;
const MAP_KEYS = ["title", "date", "place", "archive", "reference", "collection", "rights", "about"] as const;

export function validateWillFields(input: unknown, partial = false): Partial<WillFields> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalidInput("fields must be an object.", { field: "fields" });
  const raw = input as Record<string, unknown>;
  rejectUnknown(raw, WILL_KEYS);
  const out: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(raw, k);
  if (!partial || has("surname")) out.surname = cleanString(raw.surname, "surname", 200, true);
  for (const k of ["firstName", "occupation", "parish", "county", "archive", "reference"] as const)
    if (!partial || has(k)) out[k] = cleanString(raw[k], k, 300, false);
  if (!partial || has("about")) out.about = cleanString(raw.about, "about", 2000, false);
  if (!partial || has("yearProved")) {
    const y = raw.yearProved;
    if (y === undefined || y === null) out.yearProved = null;
    else if (typeof y === "number" && Number.isInteger(y) && y >= 1000 && y <= 2100) out.yearProved = y;
    else throw invalidInput("yearProved must be a year from 1000 to 2100, or null.", { field: "yearProved" });
  }
  return out as Partial<WillFields>;
}
export function validateMapFields(input: unknown, partial = false): Partial<MapFields> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw invalidInput("fields must be an object.", { field: "fields" });
  const raw = input as Record<string, unknown>;
  rejectUnknown(raw, MAP_KEYS);
  const out: Record<string, unknown> = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(raw, k);
  if (!partial || has("title")) out.title = cleanString(raw.title, "title", 300, true);
  for (const k of ["date", "place", "archive", "reference", "collection", "rights"] as const)
    if (!partial || has(k)) out[k] = cleanString(raw[k], k, 500, false);
  if (!partial || has("about")) out.about = cleanString(raw.about, "about", 2000, false);
  return out as Partial<MapFields>;
}
export function validateFields(kind: RecordKind, input: unknown, partial = false): Partial<WillFields> | Partial<MapFields> {
  return kind === "WILL" ? validateWillFields(input, partial) : validateMapFields(input, partial);
}
export function validateDownloadRights(value: unknown, required = true): DownloadRights | undefined {
  if (value === undefined) {
    if (required) throw invalidInput("downloadRights is required.", { field: "downloadRights" });
    return undefined;
  }
  if (value !== "MEMBERS_DOWNLOAD" && value !== "VIEW_ONLY" && value !== "PRIVATE")
    throw invalidInput("downloadRights must be MEMBERS_DOWNLOAD, VIEW_ONLY or PRIVATE.", { field: "downloadRights" });
  return value;
}
export type FileRightsStatus = "allowed" | "restricted" | "unknown";
export interface FileRightsPatch {
  rightsStatus: FileRightsStatus; rightsEvidence: string | null; reason: string | null;
}
/**
 * Per-file rights change (uploaded files start 'unknown' and can never
 * publish until an Admin/Editor records rights here). 'allowed' requires
 * recorded evidence (source/licence note); it is never inferred.
 */
export function validateFileRightsPatch(body: Record<string, unknown>): FileRightsPatch {
  rejectUnknown(body, ["rightsStatus", "rightsEvidence", "reason"]);
  const status = body.rightsStatus;
  if (status !== "allowed" && status !== "restricted" && status !== "unknown")
    throw invalidInput("rightsStatus must be allowed, restricted or unknown.", { field: "rightsStatus" });
  let evidence: string | null = null;
  if (body.rightsEvidence !== undefined && body.rightsEvidence !== null) {
    if (typeof body.rightsEvidence !== "string")
      throw invalidInput("rightsEvidence must be a string.", { field: "rightsEvidence" });
    evidence = body.rightsEvidence.trim() || null;
    if (evidence && (evidence.length > 1000 || control.test(evidence)))
      throw invalidInput("rightsEvidence must be at most 1000 characters.", { field: "rightsEvidence" });
  }
  if (status === "allowed" && (!evidence || evidence.length < 10))
    throw invalidInput(
      "rightsEvidence (at least 10 characters: licence/source note) is required to mark a file allowed.",
      { field: "rightsEvidence" });
  if (status === "unknown") evidence = null;
  return { rightsStatus: status, rightsEvidence: evidence, reason: optionalReason(body) };
}
export function validatePublicDisplayRights(value: unknown): PublicDisplayRights | undefined {
  if (value === undefined) return undefined;
  if (value !== "EVIDENCED" && value !== "UNKNOWN" && value !== "RESTRICTED")
    throw invalidInput("publicDisplayRights must be EVIDENCED, UNKNOWN or RESTRICTED.", { field: "publicDisplayRights" });
  return value;
}

/** If-Match: "v<N>" — missing 428, malformed 400. Stale is checked by caller. */
export function parseIfMatch(request: Request): number {
  const raw = request.headers.get("if-match");
  if (!raw) throw preconditionRequired();
  const m = raw.trim().match(/^"v([1-9][0-9]*)"$/);
  if (!m) throw badRequest('If-Match must be of the form "v<N>".');
  return Number(m[1]);
}
export function requireIdempotencyKey(request: Request): string {
  const raw = request.headers.get("idempotency-key");
  if (!raw || !isUuid(raw)) throw badRequest("Idempotency-Key must be a UUID.");
  return raw;
}
export function optionalIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("idempotency-key");
  if (raw === null) return null;
  if (!isUuid(raw)) throw badRequest("Idempotency-Key must be a UUID.");
  return raw;
}
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}
export async function payloadHash(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stableStringify(value)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface ListQuery { cursor: string | null; limit: number; q: string; status: string }
export function parseListQuery(url: URL, admin: boolean): ListQuery {
  const allowed = new Set(["cursor", "limit", "q", ...(admin ? ["status"] : [])]);
  for (const key of url.searchParams.keys())
    if (!allowed.has(key)) throw badRequest(`Unknown query parameter: ${key}.`);
  const single = (k: string) => {
    const all = url.searchParams.getAll(k);
    if (all.length > 1) throw badRequest(`Query parameter ${k} must appear once.`);
    return all[0] ?? null;
  };
  const rawLimit = single("limit");
  let limit = LIST_DEFAULT_LIMIT;
  if (rawLimit !== null) {
    if (!/^[1-9][0-9]*$/.test(rawLimit)) throw badRequest("limit must be a positive integer.");
    limit = Number(rawLimit);
    if (limit > LIST_MAX_LIMIT) throw badRequest(`limit must be at most ${LIST_MAX_LIMIT}.`);
  }
  const q = (single("q") ?? "").trim();
  if (q.length > 120 || control.test(q)) throw badRequest("q must be at most 120 characters.");
  const status = single("status") ?? "ALL";
  if (!["ALL", "PUBLISHED", "DRAFT", "NEEDS_REVIEW", "UNPUBLISHED"].includes(status))
    throw badRequest("status is not a recognised value.");
  const cursor = single("cursor");
  if (cursor !== null && (cursor.length < 4 || cursor.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(cursor)))
    throw badRequest("cursor is malformed.");
  return { cursor, limit, q, status };
}
export function encodeCursor(updatedAt: string, id: string): string {
  const bytes = new TextEncoder().encode(JSON.stringify({ u: updatedAt, i: id }));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function decodeCursor(cursor: string): { updatedAt: string; id: string } {
  try {
    const binary = atob(cursor.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - cursor.length % 4) % 4));
    const raw = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0))));
    if (!raw || typeof raw.u !== "string" || !isUuid(raw.i) || Number.isNaN(Date.parse(raw.u))) throw new Error();
    return { updatedAt: raw.u, id: raw.i };
  } catch { throw badRequest("cursor is malformed."); }
}

export interface UploadStageInput { fileName: string; mimeType: string; byteLength: number; sha256: string }
export function validateUploadStage(body: Record<string, unknown>): UploadStageInput {
  rejectUnknown(body, ["fileName", "mimeType", "byteLength", "sha256"]);
  const fileName = cleanString(body.fileName, "fileName", 200, true)!;
  if (/[/\\]/.test(fileName) || fileName === "." || fileName === "..")
    throw invalidInput("fileName must not contain path separators.", { field: "fileName" });
  if (typeof body.mimeType !== "string" || !(UPLOAD_MIME_TYPES as readonly string[]).includes(body.mimeType))
    throw unsupportedMedia();
  if (typeof body.byteLength !== "number" || !Number.isSafeInteger(body.byteLength) || body.byteLength < 1)
    throw invalidInput("byteLength must be a positive integer.", { field: "byteLength" });
  if (body.byteLength > MAX_FILE_BYTES) throw payloadTooLarge();
  if (typeof body.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.sha256))
    throw invalidInput("sha256 must be 64 lowercase hex characters.", { field: "sha256" });
  return { fileName, mimeType: body.mimeType, byteLength: body.byteLength, sha256: body.sha256 };
}

export const EXPORT_COLUMNS: Record<RecordKind, string[]> = {
  WILL: ["id", "status", "surname", "firstName", "occupation", "yearProved", "parish", "county", "archive", "reference", "downloadRights", "about", "updatedAt"],
  MAP: ["id", "status", "title", "date", "place", "archive", "reference", "collection", "rights", "downloadRights", "about", "updatedAt"],
};
export function exportRow(kind: RecordKind, record: CatalogueRecord): Record<string, unknown> {
  const fields = record.fields as unknown as Record<string, unknown>;
  const row: Record<string, unknown> = {};
  for (const col of EXPORT_COLUMNS[kind]) {
    if (col === "id") row[col] = record.id;
    else if (col === "status") row[col] = record.status;
    else if (col === "downloadRights") row[col] = record.downloadRights;
    else if (col === "updatedAt") row[col] = record.updatedAt;
    else row[col] = fields[col] ?? null;
  }
  return row;
}
function csvCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  let text = String(value);
  // Formula injection incl. leading tab/space/control bypasses ("\t=cmd",
  // " =cmd", "|cmd", "%cmd"): neutralise with a leading apostrophe.
  if (/^[\s\u0000-\u001f]*[=+\-@|%]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export function toCsv(kind: RecordKind, rows: Record<string, unknown>[]): string {
  const cols = EXPORT_COLUMNS[kind];
  return [cols.join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n") + "\r\n";
}

export function toPublicWill(record: CatalogueRecord): PublicWill {
  const f = record.fields as WillFields;
  return {
    id: record.id, kind: "WILL", surname: f.surname, firstName: f.firstName,
    occupation: f.occupation, yearProved: f.yearProved, parish: f.parish,
    county: f.county, archive: f.archive, reference: f.reference, status: "PUBLISHED",
  };
}
export function toPublicMap(
  record: CatalogueRecord, preview: "BLURRED" | "PLACEHOLDER", fileName: string | null,
): PublicMap {
  const f = record.fields as MapFields;
  return {
    id: record.id, kind: "MAP", title: f.title, date: f.date, place: f.place,
    archive: f.archive, reference: f.reference, collection: f.collection,
    rights: f.rights, status: "PUBLISHED", preview, fileName,
    downloadRights: record.downloadRights,
  };
}
