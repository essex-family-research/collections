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
  AdminError, dataResponse, dependencyUnavailable, errorResponse, EXPORT_MAX_ROWS,
  exportRow, forbidden, idempotencyConflict, invalidInput, invalidTransition, isUuid,
  listResponse, notFound, optionalIdempotencyKey, optionalReason, parseIfMatch,
  parseJsonBody, parseListQuery, payloadHash, rateLimited, requestIdOf,
  requireIdempotencyKey, toCsv, toPublicMap, toPublicWill, unauthenticated,
  validateDownloadRights, validateFields, validatePublicDisplayRights,
  validateUploadStage, versionConflict,
  type AdminAction, type RecordKind,
} from "./contracts.ts";
import {
  audit, catalogueStats, createRecord, exportRecords, filesForRecord,
  findIdempotent, getRecord, hasPublishedDuplicate, listRecords, storeIdempotent,
  toCatalogueRecord, transitionRecord, updateRecord,
  type AdminDb, type StoredRecord,
} from "./records.ts";
import { studioAuthorizer, verifyAdminActor, type AdminActor, type AuthorizeResult } from "./auth.ts";
import { evaluateEligibility } from "./eligibility.ts";
import { applyOperation, lookupOperation, validateOperation } from "./operations.ts";
import {
  cleanupExpiredUploads, completeUpload, getUpload, putUploadContent, stageUpload,
  type R2Like,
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
async function adminActor(ctx: Ctx, request: Request, action: AdminAction): Promise<AdminActor> {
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
  const prior = await findIdempotent(db, actor.actorId, request.method, path, key);
  if (prior) {
    if (prior.payloadHash !== hash) throw idempotencyConflict();
    return new Response(JSON.stringify(prior.body), {
      status: prior.status,
      headers: {
        "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
        ...(prior.etag ? { ETag: prior.etag } : {}),
      },
    });
  }
  const r = await run();
  const responseBody = { data: r.data };
  await storeIdempotent(db, actor.actorId, request.method, path, key, hash,
    r.status, responseBody, r.version ? `"v${r.version}"` : null);
  return dataResponse(r.data, r.status, r.version);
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
  return idempotent(ctx, db, actor, request, key, body, async () => {
    const fields = validateFields(kind, body.fields);
    const downloadRights = validateDownloadRights(body.downloadRights)!;
    const record = await createRecord(db, (ctx.deps.uuid ?? crypto.randomUUID)(), kind,
      fields as never, downloadRights);
    await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.created`,
      kind, record.id, "SUCCESS", null, ctx.requestId);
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
  return dataResponse(toCatalogueRecord(record), 200, record.version);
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
    if (!["fields", "downloadRights", "publicDisplayRights", "publicDisplayEvidence"].includes(k))
      throw invalidInput(`Unknown field: ${k}.`, { field: k });
  const record = assertRecord(await getRecord(db, kind, id));
  if (ifMatch !== record.version) {
    await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.update_denied`,
      kind, id, "DENIED", "version_conflict", ctx.requestId);
    throw versionConflict(record.version);
  }
  const updated = await updateRecord(db, record, {
    fields: body.fields !== undefined ? validateFields(kind, body.fields, true) : undefined,
    downloadRights: validateDownloadRights(body.downloadRights, false),
    publicDisplayRights: validatePublicDisplayRights(body.publicDisplayRights),
    publicDisplayEvidence: body.publicDisplayEvidence === undefined ? undefined
      : body.publicDisplayEvidence === null ? null
      : typeof body.publicDisplayEvidence === "string" && body.publicDisplayEvidence.length <= 1000
        ? body.publicDisplayEvidence : (() => { throw invalidInput("publicDisplayEvidence is invalid.", { field: "publicDisplayEvidence" }); })(),
  });
  if (!updated) throw versionConflict(record.version);
  await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.updated`,
    kind, id, "SUCCESS", null, ctx.requestId);
  return dataResponse(toCatalogueRecord(updated), 200, updated.version);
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
    const body = request.headers.get("content-length") === "0" ? {} : await parseJsonBody(request).catch(() => ({}));
    const reason = optionalReason(body);
    return idempotent(ctx, db, actor, request, key, body, async () => {
      const record = assertRecord(await getRecord(db, kind, id));
      if (ifMatch !== record.version) throw versionConflict(record.version);
      const target = verb === "publish" ? "PUBLISHED" : verb === "unpublish" ? "UNPUBLISHED" : "DELETED";
      if (verb === "publish" && record.status === "PUBLISHED")
        throw invalidTransition("Record is already published.");
      if (verb === "unpublish" && record.status !== "PUBLISHED")
        throw invalidTransition("Only a published record can be unpublished.");
      const updated = await transitionRecord(db, record, target);
      if (!updated) throw versionConflict(record.version);
      await audit(db, actor.actorKind, actor.actorId,
        `admin.${kindPath(kind)}.${verb === "delete" ? "deleted" : `${verb}ed`}`,
        kind, id, "SUCCESS", reason, ctx.requestId);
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
    void cleanupExpiredUploads(db, requireBucket(ctx)).catch(() => 0);
    const upload = await stageUpload(db, record, actor.actorId, input,
      (ctx.deps.uuid ?? crypto.randomUUID)());
    return {
      status: 201, version: upload.version,
      data: { id: upload.id, version: upload.version, status: upload.status, expiresAt: upload.expiresAt },
    };
  });
});
export const adminUploadContent = (kind: RecordKind, id: string, uploadId: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  await adminActor(ctx, request, "CATALOGUE_UPLOAD");
  const db = requireDb(ctx);
  const bucket = requireBucket(ctx);
  if (!isUuid(id) || !isUuid(uploadId)) throw notFound("Upload not found.");
  const ifMatch = parseIfMatch(request);
  assertRecord(await getRecord(db, kind, id));
  const upload = await getUpload(db, id, uploadId);
  if (!upload) throw notFound("Upload not found.");
  const bytes = await request.arrayBuffer();
  const updated = await putUploadContent(db, bucket, upload, bytes,
    request.headers.get("content-type"), ifMatch);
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
      ifMatch, (ctx.deps.uuid ?? crypto.randomUUID)());
    await audit(db, actor.actorKind, actor.actorId, `admin.${kindPath(kind)}.upload_completed`,
      kind, id, "SUCCESS", null, ctx.requestId);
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
  await adminActor(ctx, request, "CATALOGUE_READ");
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
    if (k !== "format") throw new AdminError(400, "malformed_request", `Unknown query parameter: ${k}.`);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "csv" && format !== "json")
    throw invalidInput("format must be csv or json.", { field: "format" });
  const records = await exportRecords(db, kind, EXPORT_MAX_ROWS);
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
  const result = await applyOperation(db, operationId, input);
  await audit(db, actor.actorKind, actor.actorId, "admin.operation.applied",
    input.targetKind, input.targetId, "SUCCESS", input.decision, ctx.requestId);
  return dataResponse(result);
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
  if (kind === "WILL")
    return listResponse(page.items.map((r) => toPublicWill(toCatalogueRecord(r))), page.nextCursor);
  const items = [];
  for (const record of page.items) {
    const files = await filesForRecord(db, record.id);
    const image = files.find((f) => f.mimeType.startsWith("image/")) ?? files[0];
    items.push(toPublicMap(toCatalogueRecord(record),
      blurredEligible(record) ? "BLURRED" : "PLACEHOLDER", image?.fileName ?? null));
  }
  return listResponse(items, page.nextCursor);
});
export const publicGet = (kind: RecordKind, id: string) => wrap(async (ctx) => {
  const request = ctxRequest(ctx);
  guardRate(request);
  const db = requireDb(ctx);
  if (!isUuid(id)) throw notFound("Record not found.");
  const record = await getRecord(db, kind, id);
  if (!record || record.status !== "PUBLISHED") throw notFound("Record not found.");
  if (kind === "WILL") return dataResponse(toPublicWill(toCatalogueRecord(record)));
  const files = await filesForRecord(db, id);
  const image = files.find((f) => f.mimeType.startsWith("image/")) ?? files[0];
  return dataResponse(toPublicMap(toCatalogueRecord(record),
    blurredEligible(record) ? "BLURRED" : "PLACEHOLDER", image?.fileName ?? null));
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
  const file = mode === "image"
    ? files.find((f) => f.mimeType.startsWith("image/"))
    : files[0];
  if (!file) throw notFound("Map file not found.");
  if (file.rightsStatus !== "allowed")
    throw forbidden("File rights do not permit member access yet.");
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
