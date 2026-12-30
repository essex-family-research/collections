/**
 * Admin/public/member endpoint service (tasks 3.5-3.11 integration, 3.9).
 * Astro route files are thin wrappers around these handlers so the contract
 * suite can exercise real logic with injected DB/R2/auth dependencies.
 *
 * Fail-closed defaults: without COLLECTIONS_ADMIN_DATABASE_URL every Admin and
 * public-metadata route is 503, guest file requests are 401, and the blurred
 * preview is 404/no-bytes. Switches stay OFF; nothing here enables them.
 */
import {
  AdminError, dataResponse, dependencyUnavailable, duplicateRecord, errorResponse, EXPORT_MAX_ROWS,
  exportRow, forbidden, idempotencyConflict, invalidInput, invalidTransition, isUuid,
  listResponse, notFound, optionalIdempotencyKey, optionalReason, parseIfMatch,
  parseJsonBody, parseListQuery, payloadHash, rateLimited, requestIdOf,
  requireIdempotencyKey, toCsv, toPublicMap, toPublicWill, unauthenticated,
  validateDownloadRights, validateFields, validateFileRightsPatch, validatePublicDisplayRights,
  validateUploadStage, versionConflict,
  type AdminAction, type RecordKind,
} from "./contracts.ts";
import {
  audit, catalogueStats, completeIdempotent, createRecord, exportRecords, filesByIds,
  filesForRecord, getRecord, hasDuplicateRecord, hasPublishedDuplicate, listRecords,
  releaseIdempotent, reserveIdempotent, toAdminRecord, toCatalogueRecord,
  transitionRecord, updateFileRights, updateRecord,
  type AdminDb, type AuditInfo, type StoredRecord,
} from "./records.ts";
import { studioAuthorizer, verifyAdminActor, type AdminActor, type AuthorizeResult } from "./auth.ts";
import { evaluateEligibility } from "./eligibility.ts";
import { applyOperation, lookupOperation, validateOperation } from "./operations.ts";
import {
  cleanupExpiredUploads, completeUpload, getUpload, putUploadContent, readBounded,
  stageUpload, type R2Like,
} from "./uploads.ts";
import { blurredEligible, blurredPreviewResponse } from "./blurred-preview.ts";
import { allowRequest, clientIp } from "../wills/server/http.ts";
import { dbFromUrl } from "../wills/server/repository.ts";
import {
  claimIdentityNonce, nonceClaimFromDb, NonceClaimUnavailable,
  verifyIdentitySignature,
} from "../wills/server/identity.ts";

export interface ServiceDeps {
  db?: AdminDb | null;
  bucket?: R2Like | null;
  claimNonce?: (nonce: string, exp: number) => Promise<boolean>;
  authorize?: (actor: AdminActor, action: AdminAction) => Promise<AuthorizeResult>;
  uuid?: () => string;
}
interface Ctx { env: Record<string, unknown>; deps: ServiceDeps; requestId: string }

function resolveDb(ctx: Ctx): AdminDb | null {
  if (ctx.deps.db !== undefined) return ctx.deps.db;
  const url = ctx.env.COLLECTIONS_ADMIN_DATABASE_URL;
  return typeof url === "string" && url ? dbFromUrl(url) : null;
}
function resolveBucket(ctx: Ctx): R2Like | null {
  if (ctx.deps.bucket !== undefined) return ctx.deps.bucket;
  const bucket = ctx.env.ARCHIVES as R2Like | undefined;
  return bucket && typeof bucket.get === "function" ? bucket : null;
}
function requireDb(ctx: Ctx): AdminDb {
  const db = resolveDb(ctx);
  if (!db) throw dependencyUnavailable("Catalogue storage is not configured.");
  return db;
}
function requireBucket(ctx: Ctx): R2Like {
  const bucket = resolveBucket(ctx);
  if (!bucket) throw dependencyUnavailable("File storage is not configured.");
  return bucket;
}
/** Same-origin CSRF check for Admin writes (assertion auth is not ambient,
 * but a cross-site browser request must still never drive a write). */
function assertSameOrigin(request: Request) {
  if (request.method === "GET" || request.method === "HEAD") return;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none")
    throw forbidden("Cross-site Admin writes are not permitted.");
  const origin = request.headers.get("origin");
  if (origin) {
    let originUrl: URL;
    try { originUrl = new URL(origin); } catch { throw forbidden("Cross-site Admin writes are not permitted."); }
    if (originUrl.origin !== new URL(request.url).origin)
      throw forbidden("Cross-site Admin writes are not permitted.");
  }
}
async function adminActor(ctx: Ctx, request: Request, action: AdminAction): Promise<AdminActor> {
  assertSameOrigin(request);
  const db = resolveDb(ctx);
  return verifyAdminActor(request, ctx.env, action, {
    claimNonce: ctx.deps.claimNonce ?? (db ? nonceClaimFromDb(db) : async () => { throw new Error("no db"); }),
    authorize: ctx.deps.authorize ?? studioAuthorizer(ctx.env),
  });
}
function guardRate(request: Request) {
  if (!allowRequest(clientIp(request))) throw rateLimited();
}
const kindPath = (kind: RecordKind) => (kind === "WILL" ? "wills" : "maps");
function isUniqueViolation(error: unknown): boolean {
  return !!error && typeof error === "object" &&
    ((error as { code?: string }).code === "23505" ||
     /duplicate key|unique/i.test(String((error as Error).message ?? "")));
}
function assertRecord(record: StoredRecord | null): StoredRecord {
  if (!record || record.status === "DELETED") throw notFound("Record not found.");
  return record;
}
async function idempotent(
  ctx: Ctx, db: AdminDb, actor: AdminActor, request: Request, key: string | null,
  body: unknown, run: () => Promise<{ status: number; data: unknown; version?: number }>,
): Promise<Response> {
  if (!key) {
    const r = await run();
    return dataResponse(r.data, r.status, r.version);
  }
  const path = new URL(request.url).pathname;
  const hash = await payloadHash(body);
  // Atomic reservation before running: concurrent same-key requests cannot
  // both execute the mutation; replay is audited as REPLAY, never SUCCESS.
  const reservation = await reserveIdempotent(db, actor.actorId, request.method, path, key, hash);
  if (reservation.kind === "conflict") throw idempotencyConflict();
  if (reservation.kind === "pending")
    throw new AdminError(409, "idempotency_conflict",
      "A request with this Idempotency-Key is still in progress; retry shortly.");
  if (reservation.kind === "replay") {
    const prior = reservation.result;
    await audit(db, actor.actorKind, actor.actorId, "admin.idempotent_replay",
      null, null, "REPLAY", path, ctx.requestId);
    return new Response(JSON.stringify(prior.body), {
      status: prior.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
        ...(prior.etag ? { ETag: prior.etag } : {}),
      },
    });
  }
  let r: { status: number; data: unknown; version?: number };
  try {
    r = await run();
  } catch (error) {
    // Failed run releases the reservation so a genuine retry can proceed.
    await releaseIdempotent(db, actor.actorId, request.method, path, key, hash).catch(() => {});
    throw error;
  }
  // Completion is retried in-process to shrink the crash window between
  // mutation commit and idempotency completion; if the process still dies
  // there, the PENDING lease (5 minutes, records.ts) expires and a
  // same-key retry takes over under the mutation's own guards.
  let completionError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await completeIdempotent(db, actor.actorId, request.method, path, key, hash,
        r.status, { data: r.data }, r.version ? `"v${r.version}"` : null);
      completionError = null;
      break;
    } catch (error) { completionError = error; }
  }
  if (completionError) throw completionError;
  return dataResponse(r.data, r.status, r.version);
}
function auditInfo(ctx: Ctx, actor: AdminActor, action: string, reason: string | null = null, before?: unknown): AuditInfo {
  return { actorKind: actor.actorKind, actorId: actor.actorId, action, reason, requestId: ctx.requestId, before };
}
const requestSlot = new WeakMap<Ctx, Request>();
function ctxRequest(ctx: Ctx): Request {
  const request = requestSlot.get(ctx);
  if (!request) throw dependencyUnavailable();
  return request;
}
function wrap(fn: (ctx: Ctx) => Promise<Response>) {
  return async (request: Request, env: Record<string, unknown>, deps: ServiceDeps = {}) => {
    const ctx: Ctx = { env, deps, requestId: requestIdOf(request) };
    requestSlot.set(ctx, request);
    try { return await fn(ctx); }
    catch (error) { return errorResponse(error, ctx.requestId); }
  };
}

/* ---------------- Admin catalogue CRUD (3.5 / 3.6) ---------------- */
export const adminList = (kind: RecordKind) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "CATALOGUE_READ");
  const db = requireDb(ctx);
  const query = parseListQuery(new URL(request.url), true);
  const page = await listRecords(db, kind, query, false);
  return listResponse(page.items.map(toCatalogueRecord), page.nextCursor);
});
export const adminCreate = (kind: RecordKind) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_WRITE");
  const db = requireDb(ctx);
  const key = requireIdempotencyKey(request);
  const body = await parseJsonBody(request);
  for (const k of Object.keys(body))
    if (!["fields", "downloadRights", "fileIds"].includes(k))
      throw invalidInput(`Unknown field: ${k}.`, { field: k });
  return idempotent(ctx, db, actor, request, key, body, async () => {
    const fields = validateFields(kind, body.fields);
    const downloadRights = validateDownloadRights(body.downloadRights)!;
    // fileIds are handled, never silently ignored: files attach via uploads,
    // so a create naming existing files conflicts and unknown ids are 422.
    if (body.fileIds !== undefined) {
      if (!Array.isArray(body.fileIds) || body.fileIds.some((id) => !isUuid(id)) ||
          new Set(body.fileIds).size !== body.fileIds.length)
        throw invalidInput("fileIds must be an array of unique UUIDs.", { field: "fileIds" });
      if (body.fileIds.length) {
        const existing = await filesByIds(db, body.fileIds as string[]);
        if (existing.length)
          throw new AdminError(409, "duplicate_record",
            "Those files are already attached to a record; attach files via uploads.");
        throw invalidInput("fileIds do not exist; attach files via uploads.", { field: "fileIds" });
      }
    }
    if (await hasDuplicateRecord(db, kind, fields as { archive?: string | null; reference?: string | null }))
      throw duplicateRecord();
    let record: StoredRecord;
    try {
      record = await createRecord(db, (ctx.deps.uuid ?? (() => crypto.randomUUID()))(), kind,
        fields as never, downloadRights,
        auditInfo(ctx, actor, `admin.${kindPath(kind)}.created`, null, null));
    } catch (error) {
      if (isUniqueViolation(error)) throw duplicateRecord();
      throw error;
    }
    return { status: 201, data: toCatalogueRecord(record), version: record.version };
  });
});
export const adminGet = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "CATALOGUE_READ");
  const db = requireDb(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const record = assertRecord(await getRecord(db, kind, id));
  const files = await filesForRecord(db, id);
  return dataResponse(toAdminRecord(record, files), 200, record.version);
});
export const adminPatch = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_WRITE");
  const db = requireDb(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const ifMatch = parseIfMatch(request);
  const body = await parseJsonBody(request);
  for (const k of Object.keys(body))
    if (!["fields", "downloadRights", "publicDisplayRights", "publicDisplayEvidence", "fileIds"].includes(k))
      throw invalidInput(`Unknown field: ${k}.`, { field: k });
  const record = assertRecord(await getRecord(db, kind, id));
  if (ifMatch !== record.version) {
    await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.update_denied`,
      kind, id, "DENIED", "version_conflict", ctx.requestId, toCatalogueRecord(record), null);
    throw versionConflict(record.version);
  }
  let fileIds: string[] | undefined;
  if (body.fileIds !== undefined) {
    if (!Array.isArray(body.fileIds) || body.fileIds.some((id) => !isUuid(id)) ||
        new Set(body.fileIds).size !== body.fileIds.length ||
        body.fileIds.length !== record.fileIds.length ||
        !(body.fileIds as string[]).every((id) => record.fileIds.includes(id)))
      throw invalidInput("fileIds must list exactly this record's files, in order.", { field: "fileIds" });
    fileIds = body.fileIds as string[];
  }
  const patchFields = body.fields !== undefined ? validateFields(kind, body.fields, true) : undefined;
  const merged = { ...(record.fields as object), ...(patchFields ?? {}) } as
    { archive?: string | null; reference?: string | null };
  if (await hasDuplicateRecord(db, kind, merged, id)) throw duplicateRecord();
  let updated: StoredRecord | null;
  try {
    updated = await updateRecord(db, record, {
      fields: patchFields,
      downloadRights: validateDownloadRights(body.downloadRights, false),
      publicDisplayRights: validatePublicDisplayRights(body.publicDisplayRights),
      publicDisplayEvidence: body.publicDisplayEvidence === undefined ? undefined
      : body.publicDisplayEvidence === null ? null
      : typeof body.publicDisplayEvidence === "string" && body.publicDisplayEvidence.length <= 1000
        ? body.publicDisplayEvidence : (() => { throw invalidInput("publicDisplayEvidence is invalid.", { field: "publicDisplayEvidence" }); })(),
    }, auditInfo(ctx, actor, `admin.${kindPath(kind)}.updated`, null, toCatalogueRecord(record)), fileIds);
  } catch (error) {
    // Concurrent create/patch won the archive+reference unique index.
    if (isUniqueViolation(error)) throw duplicateRecord();
    throw error;
  }
  if (!updated) throw versionConflict(record.version);
  return dataResponse(toCatalogueRecord(updated), 200, updated.version);
});
/**
 * PATCH /api/admin/{wills|maps}/{id}/files/{fileId}
 * Set a file's rightsStatus (uploaded files start 'unknown' and block
 * publish). 'allowed' requires rightsEvidence; the change, evidence,
 * record version bump and audit row commit in one statement. If-Match is
 * the record version. A published record's file cannot be downgraded
 * (unpublish first).
 */
export const adminFilePatch = (kind: RecordKind, id: string, fileId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_WRITE");
  const db = requireDb(ctx);
  if (!isUuid(id) || !isUuid(fileId)) throw notFound("File not found.");
  const ifMatch = parseIfMatch(request);
  const patch = validateFileRightsPatch(await parseJsonBody(request));
  const record = assertRecord(await getRecord(db, kind, id));
  const files = await filesForRecord(db, id);
  const file = files.find((f) => f.id === fileId);
  if (!file) throw notFound("File not found.");
  if (ifMatch !== record.version) {
    await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.file_rights_denied`,
      kind, id, "DENIED", "version_conflict", ctx.requestId,
      { fileId, rightsStatus: file.rightsStatus }, null);
    throw versionConflict(record.version);
  }
  if (record.status === "PUBLISHED" && patch.rightsStatus !== "allowed")
    throw invalidTransition("Unpublish the record before downgrading file rights.");
  const result = await updateFileRights(db, record, fileId,
    patch.rightsStatus, patch.rightsEvidence,
    auditInfo(ctx, actor, `admin.${kindPath(kind)}.file_rights_updated`, patch.reason,
      { fileId, rightsStatus: file.rightsStatus, rightsEvidence: file.rightsEvidence ?? null }));
  if (!result) {
    const current = await getRecord(db, kind, id);
    if (current && current.version !== record.version) throw versionConflict(current.version);
    throw invalidTransition("File rights could not be updated; reload and retry.");
  }
  return dataResponse({
    id: result.id, recordId: result.recordId, rightsStatus: result.rightsStatus,
    rightsEvidence: result.rightsEvidence, version: result.recordVersion,
  }, 200, result.recordVersion);
});
export const adminTransition = (kind: RecordKind, id: string, verb: "publish" | "unpublish" | "delete") =>
  wrap(async (ctx) => {
    const request = ctxRequest(ctx);
    guardRate(request);
    const actor = await adminActor(ctx, request, verb === "delete" ? "CATALOGUE_WRITE" : "CATALOGUE_PUBLISH");
    const db = requireDb(ctx);
    if (!isUuid(id)) throw notFound("Record not found.");
    const ifMatch = parseIfMatch(request);
    const key = verb === "delete" ? optionalIdempotencyKey(request) : requireIdempotencyKey(request);
    const body = request.headers.get("content-length") === "0" ? {}
      : await parseJsonBody(request).catch((error) => {
          if (error instanceof AdminError && error.status === 413) throw error;
          return {};
        });
    const reason = optionalReason(body);
    return idempotent(ctx, db, actor, request, key, body, async () => {
      const record = assertRecord(await getRecord(db, kind, id));
      if (ifMatch !== record.version) throw versionConflict(record.version);
      const target = verb === "publish" ? "PUBLISHED" : verb === "unpublish" ? "UNPUBLISHED" : "DELETED";
      if (verb === "publish" && record.status === "PUBLISHED")
        throw invalidTransition("Record is already published.");
      if (verb === "unpublish" && record.status !== "PUBLISHED")
        throw invalidTransition("Only a published record can be unpublished.");
      if (verb === "publish") {
        // Publish re-runs eligibility; Muse additionally needs the
        // auto-publish switch, which stays OFF unless explicitly enabled.
        if (actor.actorKind === "MUSE" && ctx.env.COLLECTIONS_AUTO_PUBLISH_ENABLED !== "true")
          throw forbidden("Muse auto-publish is switched off.");
        const files = await filesForRecord(db, id);
        const duplicate = await hasPublishedDuplicate(db, record);
        const verdict = evaluateEligibility(record, files, duplicate, 1);
        if (verdict.verdict !== "PASS")
          throw new AdminError(409, "eligibility_hold",
            "Record is not eligible to publish yet.", { reasons: verdict.reasons });
      }
      const updated = await transitionRecord(db, record, target,
        auditInfo(ctx, actor, `admin.${kindPath(kind)}.${verb === "delete" ? "deleted" : `${verb}ed`}`,
          reason, toCatalogueRecord(record)),
        { requireEligible: verb === "publish" });
      if (!updated) {
        const current = await getRecord(db, kind, id);
        if (current && current.version !== record.version) throw versionConflict(current.version);
        if (verb === "publish")
          throw new AdminError(409, "eligibility_hold", "Record is not eligible to publish yet.");
        throw versionConflict(record.version);
      }
      // Fixture shape: publish returns the full record; unpublish/delete the summary.
      const data = verb === "publish" ? toCatalogueRecord(updated)
        : { id: updated.id, kind: updated.kind, status: updated.status, version: updated.version };
      return { status: 200, data, version: updated.version };
    });
  });

/* ---------------- Uploads (3.3 via 3.5/3.6) ---------------- */
export const adminUploadStage = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_UPLOAD");
  const db = requireDb(ctx);
  requireBucket(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const ifMatch = parseIfMatch(request);
  const key = requireIdempotencyKey(request);
  const body = await parseJsonBody(request);
  const input = validateUploadStage(body);
  return idempotent(ctx, db, actor, request, key, body, async () => {
    const record = assertRecord(await getRecord(db, kind, id));
    if (ifMatch !== record.version) throw versionConflict(record.version);
    // Awaited (bounded, this record only) so expired reservations release
    // their quota counter before the atomic stage check.
    await cleanupExpiredUploads(db, requireBucket(ctx), 50, id).catch(() => 0);
    const upload = await stageUpload(db, record, actor.actorId, input,
      (ctx.deps.uuid ?? (() => crypto.randomUUID()))(), new Date(),
      auditInfo(ctx, actor, `admin.${kindPath(kind)}.upload_staged`, null, toCatalogueRecord(record)));
    return {
      status: 201, version: upload.version,
      data: { id: upload.id, version: upload.version, status: upload.status, expiresAt: upload.expiresAt },
    };
  });
});
export const adminUploadContent = (kind: RecordKind, id: string, uploadId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_UPLOAD");
  const db = requireDb(ctx);
  const bucket = requireBucket(ctx);
  if (!isUuid(id) || !isUuid(uploadId)) throw notFound("Upload not found.");
  const ifMatch = parseIfMatch(request);
  assertRecord(await getRecord(db, kind, id));
  const upload = await getUpload(db, id, uploadId);
  if (!upload) throw notFound("Upload not found.");
  // Size checked from Content-Length and enforced while streaming, before
  // the whole body is buffered.
  const bytes = await readBounded(request, upload.byteLength);
  // Audit is atomic with the DB claim inside putUploadContent (or REPLAY
  // for an identical-bytes retry); no separate post-write audit to lose.
  const updated = await putUploadContent(db, bucket, upload, bytes,
    request.headers.get("content-type"), ifMatch,
    { ...auditInfo(ctx, actor, `admin.${kindPath(kind)}.upload_content`, null,
        { uploadId, status: upload.status, version: upload.version }),
      targetKind: kind });
  return dataResponse({ id: updated.id, version: updated.version, status: updated.status }, 200, updated.version);
});
export const adminUploadComplete = (kind: RecordKind, id: string, uploadId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "CATALOGUE_UPLOAD");
  const db = requireDb(ctx);
  const bucket = requireBucket(ctx);
  if (!isUuid(id) || !isUuid(uploadId)) throw notFound("Upload not found.");
  const ifMatch = parseIfMatch(request);
  const key = requireIdempotencyKey(request);
  const body = await parseJsonBody(request);
  if (typeof body.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(body.sha256))
    throw invalidInput("sha256 must be 64 lowercase hex characters.", { field: "sha256" });
  return idempotent(ctx, db, actor, request, key, body, async () => {
    const record = assertRecord(await getRecord(db, kind, id));
    const upload = await getUpload(db, id, uploadId);
    if (!upload) throw notFound("Upload not found.");
    const result = await completeUpload(db, bucket, record, upload, body.sha256 as string,
      ifMatch, (ctx.deps.uuid ?? (() => crypto.randomUUID()))(),
      auditInfo(ctx, actor, `admin.${kindPath(kind)}.upload_completed`, null,
        { uploadId, status: upload.status, version: upload.version }));
    return { status: 200, data: result, version: result.version };
  });
});

/* ---------------- Eligibility / stats / exports / operations ---------------- */
export const adminEligibility = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "ELIGIBILITY_EVALUATE");
  const db = requireDb(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const body = await parseJsonBody(request);
  if (typeof body.recordVersion !== "number" || typeof body.policyVersion !== "number")
    throw invalidInput("recordVersion and policyVersion are required numbers.");
  const record = await getRecord(db, kind, id);
  if (!record || record.status === "DELETED") throw notFound("Record not found.");
  const files = await filesForRecord(db, id);
  const duplicate = await hasPublishedDuplicate(db, record);
  const verdict = evaluateEligibility(record, files, duplicate, body.policyVersion);
  if (body.recordVersion !== record.version) {
    verdict.verdict = "HOLD";
    verdict.reasons = ["record_version_mismatch", ...verdict.reasons];
  }
  return dataResponse(verdict);
});
export const adminStats = wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "STATS_READ");
  const db = requireDb(ctx);
  const stats = await catalogueStats(db);
  return dataResponse({ ...stats, asOf: new Date().toISOString() });
});
export const adminExport = (kind: RecordKind) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "CATALOGUE_EXPORT");
  const db = requireDb(ctx);
  const url = new URL(request.url);
  for (const k of url.searchParams.keys())
    if (k !== "format" && k !== "status") throw new AdminError(400, "malformed_request", `Unknown query parameter: ${k}.`);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "csv" && format !== "json")
    throw invalidInput("format must be csv or json.", { field: "format" });
  const status = url.searchParams.get("status") ?? "ALL";
  if (!["ALL", "PUBLISHED", "DRAFT", "NEEDS_REVIEW", "UNPUBLISHED"].includes(status))
    throw invalidInput("status is not a recognised value.", { field: "status" });
  const records = await exportRecords(db, kind, EXPORT_MAX_ROWS, status);
  if (records.length > EXPORT_MAX_ROWS)
    throw new AdminError(422, "export_limit_exceeded",
      `Export exceeds ${EXPORT_MAX_ROWS} rows; narrow the catalogue first.`);
  const rows = records.map((r) => exportRow(kind, toCatalogueRecord(r)));
  const name = `${kindPath(kind)}-export.${format}`;
  if (format === "csv") {
    return new Response(toCsv(kind, rows), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${name}"`,
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return new Response(JSON.stringify({
    schemaVersion: 1, exportedAt: new Date().toISOString(), items: rows,
  }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    },
  });
});
export const adminOperationPost = (operationId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const actor = await adminActor(ctx, request, "DECISION_APPLY");
  const db = requireDb(ctx);
  if (!isUuid(operationId)) throw notFound("Operation not found.");
  const input = validateOperation(await parseJsonBody(request));
  const result = await applyOperation(db, operationId, input,
    auditInfo(ctx, actor, "admin.operation.applied", input.decision));
  const { replayed, ...data } = result;
  if (replayed)
    await audit(db, actor.actorKind, actor.actorId, "admin.operation.applied",
      input.targetKind, input.targetId, "REPLAY", input.decision, ctx.requestId, null, data);
  // NO_EFFECT / replay are audited as such inside applyOperation / above,
  // never as SUCCESS.
  return dataResponse(data);
});
export const adminOperationGet = (operationId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "DECISION_APPLY");
  const db = requireDb(ctx);
  if (!isUuid(operationId)) throw notFound("Operation not found.");
  const result = await lookupOperation(db, operationId);
  if (!result) throw notFound("Operation not recorded.");
  return dataResponse(result);
});

/* ---------------- Public guest metadata (3.7) + blurred (3.11) ---------------- */
export const publicList = (kind: RecordKind) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const db = requireDb(ctx);
  const query = parseListQuery(new URL(request.url), false);
  const page = await listRecords(db, kind, query, true);
  // Defence in depth: PRIVATE never appears in guest metadata.
  const visible = page.items.filter((r) => r.downloadRights !== "PRIVATE");
  if (kind === "WILL")
    return listResponse(visible.map((r) => toPublicWill(toCatalogueRecord(r))), page.nextCursor);
  const items = [];
  for (const record of visible) {
    const files = await filesForRecord(db, record.id);
    const image = files.find((f) => f.mimeType.startsWith("image/") && f.rightsStatus === "allowed");
    items.push(toPublicMap(toCatalogueRecord(record),
      blurredEligible(record, files) ? "BLURRED" : "PLACEHOLDER", image?.fileName ?? null));
  }
  return listResponse(items, page.nextCursor);
});
export const publicGet = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const db = requireDb(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const record = await getRecord(db, kind, id);
  if (!record || record.status !== "PUBLISHED" || record.downloadRights === "PRIVATE")
    throw notFound("Record not found.");
  if (kind === "WILL") return dataResponse(toPublicWill(toCatalogueRecord(record)));
  const files = await filesForRecord(db, id);
  const image = files.find((f) => f.mimeType.startsWith("image/") && f.rightsStatus === "allowed");
  return dataResponse(toPublicMap(toCatalogueRecord(record),
    blurredEligible(record, files) ? "BLURRED" : "PLACEHOLDER", image?.fileName ?? null));
});
export const publicBlurred = (id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  if (!isUuid(id)) return errorResponse(notFound("No preview is available for this map."), ctx.requestId);
  return blurredPreviewResponse(resolveDb(ctx), resolveBucket(ctx), id, ctx.requestId,
    (ctx.env.IMAGES as never) ?? null);
});

/* ---------------- Member Map media (originals member-only) ---------------- */
export const memberMapFile = (id: string, mode: "image" | "download") => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  // Guest denial first, before any DB/storage access: 401, zero bytes.
  const identity = await verifyIdentitySignature(request, ctx.env);
  if (!identity) throw unauthenticated("Member sign-in is required.");
  const db = requireDb(ctx);
  const bucket = requireBucket(ctx);
  try {
    const claimed = await claimIdentityNonce(identity,
      ctx.deps.claimNonce ?? nonceClaimFromDb(db));
    if (!claimed) throw unauthenticated("Member sign-in is required.");
  } catch (error) {
    if (error instanceof NonceClaimUnavailable)
      throw dependencyUnavailable("Member sign-in is temporarily unavailable.");
    throw error;
  }
  if (!isUuid(id)) throw notFound("Map not found.");
  const record = await getRecord(db, "MAP", id);
  if (!record || record.status !== "PUBLISHED") throw notFound("Map not found.");
  if (record.downloadRights === "PRIVATE") throw forbidden("This map is not available to members.");
  if (mode === "download" && record.downloadRights !== "MEMBERS_DOWNLOAD")
    throw forbidden("This map is view-only for members.");
  const files = await filesForRecord(db, id);
  // First rights-allowed file in sequence order; a restricted/unknown
  // first file must not shadow a later allowed image.
  const file = mode === "image"
    ? files.find((f) => f.mimeType.startsWith("image/") && f.rightsStatus === "allowed")
    : files.find((f) => f.rightsStatus === "allowed");
  if (!file) {
    if (files.length) throw forbidden("File rights do not permit member access yet.");
    throw notFound("Map file not found.");
  }
  const object = await bucket.get(file.r2Key);
  if (!object) throw dependencyUnavailable("Map file is temporarily unavailable.");
  return new Response(object.body, {
    headers: {
      "Content-Type": file.mimeType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      ...(mode === "download"
        ? { "Content-Disposition": `attachment; filename="${file.fileName.replace(/"/g, "")}"` }
        : {}),
    },
  });
});
