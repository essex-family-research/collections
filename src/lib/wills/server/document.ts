/**
 * Collections-owned member PDF endpoint logic for
 * `GET/HEAD /api/wills/:id/pdf?download=0|1`.
 *
 * Order of operations is deliberate and fail-closed:
 *   flag off -> 503; unverified member signature -> 401 (no DB access);
 *   rate limit -> 429; invalid id -> 400; missing media DB/ARCHIVES
 *   binding -> 503; database nonce claim (replay -> 401, claim store
 *   down -> 503); then (and only then) the ID-to-key lookup through the
 *   media view and the R2 byte fetch.
 *
 * The R2 object key never leaves this module: audit lines carry the Will ID,
 * subject, status, and whether a Range header was used — never the key.
 * No presigned URLs are ever produced.
 *
 * Everything here is testable through `deps` (fake db/R2/log); the Astro
 * route in `src/pages/api/wills/[id]/pdf.ts` is a thin wrapper.
 */

import {
  allowRequest,
  catalogueEnabled,
  clientIp,
} from "./http.ts";
import {
  claimIdentityNonce,
  nonceClaimFromDb,
  NonceClaimUnavailable,
  unauthorizedResponse,
  unavailableNonceClaim,
  verifyIdentitySignature,
  type NonceClaim,
} from "./identity.ts";
import { dbFromUrl, type Db } from "./repository.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_MIME = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i;

export interface DocumentRecord {
  willId: string;
  r2Key: string;
  mime: string;
  sizeBytes: number;
  originalName: string | null;
  state: string;
}

/** Structural subset of an R2 ranged GET the handler relies on. */
export interface R2ObjectLike {
  body?: BodyInit | null;
  size?: number;
  httpMetadata?: { contentType?: string } | null;
  etag?: string | null;
  range?: { offset?: number; length?: number } | null;
}
export interface R2RangeRequest {
  range?: { offset?: number; length?: number } | { suffix: number };
}
export interface R2Like {
  get(
    key: string,
    options?: R2RangeRequest,
  ): Promise<R2ObjectLike | null>;
}

export interface DocumentDeps {
  /** Injected DB (skips `env.WILLS_MEDIA_DATABASE_URL` resolution). */
  db?: Db;
  /** Injected nonce claim; defaults to claiming through the media DB. */
  claimNonce?: NonceClaim;
  /** Injected R2-like bucket (skips `env.ARCHIVES`). */
  r2?: R2Like | null;
  /** Will ID; defaults to the `/api/wills/{id}/pdf` or
   * `/collections/api/wills/{id}/pdf` path segment. */
  id?: string;
  now?: number;
  /** Structured audit sink; defaults to `console.info`. */
  audit?: (line: string) => void;
  /** Rate-limit key; defaults to the request IP. */
  rateKey?: string;
}

interface AuditFields {
  sub: string | null;
  willId: string | null;
  status: number;
  range: boolean;
}

function auditLine(fields: AuditFields): string {
  return JSON.stringify({
    event: "wills_document_access",
    sub: fields.sub,
    willId: fields.willId,
    status: fields.status,
    range: fields.range,
  });
}

function baseHeaders(): Record<string, string> {
  return {
    "Cache-Control": "private, no-store",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  };
}

function jsonError(status: number, code: string, message: string): Response {
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(status === 429 ? { "Retry-After": "60" } : {}),
    },
  });
}

const UNAVAILABLE = () =>
  jsonError(503, "service_unavailable", "Document service is temporarily unavailable.");

/**
 * Look up the document record for a published Will through the media view
 * `collections.wills_media_documents` (migration 003). The view performs
 * the published-document JOIN to the active published catalogue revision as
 * its owner, so the media role behind WILLS_MEDIA_DATABASE_URL needs no
 * catalogue or documents-table grant (legacy grants revoked by 004).
 * Held documents (e.g. DOCX originals) never appear in the view.
 */
export async function getDocument(
  db: Db,
  willId: string,
): Promise<DocumentRecord | null> {
  const rows = await db.query(
    `SELECT will_id, r2_key, mime, size_bytes, original_name, state
     FROM collections.wills_media_documents
     WHERE will_id = $1::uuid
     LIMIT 1`,
    [willId],
  );
  if (!rows.length) return null;
  const row = rows[0];
  const sizeRaw = row.size_bytes;
  const sizeBytes =
    typeof sizeRaw === "number" ? sizeRaw : Number(sizeRaw ?? 0);
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return null;
  return {
    willId: String(row.will_id),
    r2Key: String(row.r2_key),
    mime: String(row.mime ?? "application/octet-stream"),
    sizeBytes,
    originalName: row.original_name == null ? null : String(row.original_name),
    state: String(row.state ?? "published"),
  };
}

type ParsedRange =
  | { kind: "full" }
  | { kind: "range"; start: number; end: number }
  | { kind: "rejected" };

/** Parse a single RFC 7233 byte range against a known size. Multi-range and
 * malformed specs are rejected (416), per the frozen PDF contract. */
export function parseRangeHeader(
  header: string | null,
  size: number,
): ParsedRange {
  if (header === null) return { kind: "full" };
  const match = /^bytes=(.+)$/i.exec(header.trim());
  if (!match) return { kind: "rejected" };
  const spec = match[1].trim();
  if (spec.includes(",")) return { kind: "rejected" };
  const parts = /^(\d*)-(\d*)$/.exec(spec);
  if (!parts || (parts[1] === "" && parts[2] === "")) {
    return { kind: "rejected" };
  }
  const [rawStart, rawEnd] = [parts[1], parts[2]];
  if (rawStart === "") {
    // Suffix range: last N bytes.
    const suffix = Number(rawEnd);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: "rejected" };
    }
    if (size === 0) return { kind: "rejected" };
    const start = suffix >= size ? 0 : size - suffix;
    return { kind: "range", start, end: size - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start >= size) {
    return { kind: "rejected" };
  }
  if (rawEnd === "") return { kind: "range", start, end: size - 1 };
  const requestedEnd = Number(rawEnd);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { kind: "rejected" };
  }
  return { kind: "range", start, end: Math.min(requestedEnd, size - 1) };
}

function safeMime(mime: string): string {
  return SAFE_MIME.test(mime) ? mime : "application/octet-stream";
}

function safeFilename(name: string | null, willId: string, mime: string): string {
  const ext = mime === "application/pdf" ? "pdf" : mime === "image/jpeg" ? "jpg" : "bin";
  const base = (name ?? `will-${willId}.${ext}`)
    .replace(/[\\/]/g, "_")
    .replace(/[\u0000-\u001f\u007f"]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return base.length > 0 ? base : `will-${willId}.${ext}`;
}

function etagMatches(header: string, etag: string): boolean {
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .map((part) => part.trim().replace(/^W\//, ""))
    .some((candidate) => candidate === etag);
}

function willIdFromRequest(request: Request, override?: string): string | null {
  if (override !== undefined) return override;
  try {
    // Both browser namespaces: legacy /api/wills/{id}/pdf (service
    // bindings/platform) and same-domain /collections/api/wills/{id}/pdf.
    const match = new URL(request.url).pathname.match(
      /(?:\/collections)?\/api\/wills\/([^/]+)\/pdf\/?$/,
    );
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

async function cancelIfStream(body: BodyInit | null | undefined): Promise<void> {
  if (body && typeof body === "object" && "cancel" in body && typeof (body as ReadableStream).cancel === "function") {
    try {
      await (body as ReadableStream).cancel();
    } catch {
      /* already consumed or closed */
    }
  }
}

/**
 * Core handler. Returns the final `Response` for every path; never throws
 * past its own error envelope. `deps` exists so tests can prove ordering
 * (e.g. a guest request must not touch the injected db at all).
 */
export async function handleDocument(
  request: Request,
  env: Record<string, unknown>,
  deps: DocumentDeps = {},
): Promise<Response> {
  const now = deps.now ?? Date.now();
  const log = deps.audit ?? ((line: string) => console.info(line));
  const method = request.method.toUpperCase();
  let sub: string | null = null;
  let willId: string | null = deps.id !== undefined ? deps.id : willIdFromRequest(request);
  let rangeHeader = request.headers.get("Range");
  const hasRange = rangeHeader !== null;

  const respond = async (response: Response, auditedRange = hasRange) => {
    log(auditLine({ sub, willId, status: response.status, range: auditedRange }));
    return response;
  };

  // 1. Flag off -> 503, before auth, rate limiting, or any lookup.
  if (!catalogueEnabled(env)) return respond(UNAVAILABLE(), false);

  // 2. Verified member signature required before ANY lookup (fail closed).
  //    Signature/claims only here: a guest or forged request never touches
  //    the database. The single-use nonce claim runs at step 5b, after the
  //    rate limit and ID validation, immediately before the lookup.
  const identity = await verifyIdentitySignature(request, env, now);
  if (!identity) return respond(unauthorizedResponse(), false);
  sub = identity.sub;

  // 3. Best-effort isolate rate limit.
  const rateKey = deps.rateKey ?? clientIp(request);
  if (!allowRequest(rateKey, now)) {
    return respond(
      jsonError(429, "rate_limited", "Too many requests. Please try again shortly."),
    );
  }

  // 4. Validate the Will ID.
  if (method !== "GET" && method !== "HEAD") {
    return respond(
      jsonError(405, "invalid_request", "Only GET and HEAD are supported."),
      false,
    );
  }
  if (willId === null || !UUID.test(willId)) {
    return respond(jsonError(400, "invalid_request", "Invalid Will identifier."), false);
  }

  // 5. Bindings must exist before the claim and lookup. The media DB URL
  //    is split from the reader URL: this endpoint only ever holds the
  //    media role (media view + audit insert + nonce claim).
  let db: Db | null = deps.db ?? null;
  if (!db) {
    const url = env.WILLS_MEDIA_DATABASE_URL;
    if (typeof url !== "string" || url.length === 0) return respond(UNAVAILABLE(), false);
    db = dbFromUrl(url);
  }
  const r2: R2Like | null =
    deps.r2 !== undefined
      ? deps.r2
      : ((env.ARCHIVES as R2Like | undefined) ?? null);
  if (!r2) return respond(UNAVAILABLE());

  // 5b. Claim the nonce exactly once across all isolates (migration 003
  //     claim_nonce). Replay -> 401; claim store down -> 503. No fallback
  //     to per-isolate memory.
  const claim =
    deps.claimNonce ?? (db ? nonceClaimFromDb(db) : unavailableNonceClaim());
  let claimed: boolean;
  try {
    claimed = await claimIdentityNonce(identity, claim);
  } catch (cause) {
    if (cause instanceof NonceClaimUnavailable)
      return respond(UNAVAILABLE(), false);
    throw cause;
  }
  if (!claimed) return respond(unauthorizedResponse(), false);

  // 6. Lookup through the media view: published document for a published Will.
  let record: DocumentRecord | null;
  try {
    record = await getDocument(db, willId);
  } catch {
    return respond(UNAVAILABLE());
  }
  if (!record) {
    return respond(
      jsonError(404, "not_found", "Document not found."),
      false,
    );
  }
  willId = record.willId;

  const size = record.sizeBytes;
  const parsed = parseRangeHeader(rangeHeader, size);
  if (parsed.kind === "rejected") {
    const response = jsonError(416, "range_not_satisfiable", "Requested range not satisfiable.");
    response.headers.set("Content-Range", `bytes */${size}`);
    return respond(response);
  }

  // 7. Fetch bytes (single range or whole object). HEAD reads a one-byte
  // window purely to learn size/etag and never emits a body.
  const rangeRequest: R2RangeRequest =
    method === "HEAD"
      ? parsed.kind === "range"
        ? { range: { offset: parsed.start, length: parsed.end - parsed.start + 1 } }
        : { range: { offset: 0, length: 1 } }
      : parsed.kind === "range"
        ? { range: { offset: parsed.start, length: parsed.end - parsed.start + 1 } }
        : {};
  let object: R2ObjectLike | null;
  try {
    object = await r2.get(record.r2Key, rangeRequest);
  } catch {
    return respond(UNAVAILABLE());
  }
  if (!object) {
    return respond(jsonError(404, "not_found", "Document not found."), false);
  }

  const etag = typeof object.etag === "string" && object.etag.length > 0 ? object.etag : null;
  const inm = request.headers.get("If-None-Match");
  if (inm && etag && etagMatches(inm, etag)) {
    await cancelIfStream(object.body);
    const response = new Response(null, {
      status: 304,
      headers: {
        ...baseHeaders(),
        ...(etag ? { ETag: etag } : {}),
      },
    });
    return respond(response);
  }

  const contentType = safeMime(
    record.mime || object.httpMetadata?.contentType || "application/octet-stream",
  );
  const download =
    new URL(request.url).searchParams.get("download") === "1";
  const filename = safeFilename(record.originalName, record.willId, contentType);

  const headers: Record<string, string> = {
    ...baseHeaders(),
    "Content-Type": contentType,
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename="${filename}"`,
    ...(etag ? { ETag: etag } : {}),
  };

  if (parsed.kind === "range") {
    headers["Content-Range"] = `bytes ${parsed.start}-${parsed.end}/${size}`;
    headers["Content-Length"] = String(parsed.end - parsed.start + 1);
    const response = new Response(method === "HEAD" ? null : (object.body ?? null), {
      status: 206,
      headers,
    });
    if (method === "HEAD") await cancelIfStream(object.body);
    return respond(response);
  }

  headers["Content-Length"] = String(size);
  const response = new Response(method === "HEAD" ? null : (object.body ?? null), {
    status: 200,
    headers,
  });
  if (method === "HEAD") await cancelIfStream(object.body);
  return respond(response);
}
