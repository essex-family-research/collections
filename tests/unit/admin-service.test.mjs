import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const auth = await import("../../src/lib/admin/auth.ts");
const service = await import("../../src/lib/admin/service.ts");
const eligibility = await import("../../src/lib/admin/eligibility.ts");
const operations = await import("../../src/lib/admin/operations.ts");

const SECRET = ["test", "only", "assertion", "value"].join("-");
const b64url = (buf) => Buffer.from(buf).toString("base64url");
function assertionRequest(overrides = {}, action = "CATALOGUE_WRITE") {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    assertionId: "66666666-6666-4666-8666-666666666666", actorKind: "USER",
    actorId: "11111111-1111-4111-8111-111111111111", grant: "EDITOR", grantVersion: 3,
    action, aud: "collections-admin-v1", iat: now, exp: now + 60,
    nonce: "nonce-1234567890abcdef", ...overrides,
  };
  const header = b64url(JSON.stringify(claims));
  const signature = b64url(createHmac("sha256", SECRET).update(`v1.${header}`).digest());
  return new Request("https://x.test/api/admin/wills", {
    headers: { "x-essex-admin-assertion": header, "x-essex-admin-signature": signature },
  });
}
const env = { COLLECTIONS_ADMIN_ASSERTION_SECRET: SECRET };
const okDeps = {
  claimNonce: async () => true,
  authorize: async () => ({ allowed: true, role: "EDITOR", grantVersion: 3 }),
};

test("admin assertion: valid + current grant passes", async () => {
  const actor = await auth.verifyAdminActor(assertionRequest(), env, "CATALOGUE_WRITE", okDeps);
  assert.equal(actor.grant, "EDITOR");
});
test("admin assertion: no assertion 401, member grant 403, wrong action 403", async () => {
  await assert.rejects(
    auth.verifyAdminActor(new Request("https://x.test/"), env, "CATALOGUE_WRITE", okDeps),
    (e) => e.status === 401);
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest({ grant: "MEMBER" }), env, "CATALOGUE_WRITE", okDeps),
    (e) => e.status === 403);
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest(), env, "CATALOGUE_EXPORT", okDeps),
    (e) => e.status === 403);
});
test("admin assertion: replay 403, revoked grant 403, studio down 503", async () => {
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest(), env, "CATALOGUE_WRITE",
      { ...okDeps, claimNonce: async () => false }),
    (e) => e.status === 403);
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest(), env, "CATALOGUE_WRITE",
      { ...okDeps, authorize: async () => ({ allowed: false, role: null, grantVersion: null }) }),
    (e) => e.status === 403);
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest(), env, "CATALOGUE_WRITE",
      { ...okDeps, authorize: async () => { throw new Error("down"); } }),
    (e) => e.status === 503 && e.code === "dependency_unavailable");
});

const mapRecord = (overrides = {}) => ({
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", kind: "MAP", status: "DRAFT", version: 7,
  fields: { title: "Synthetic map", date: "1794", place: "Essex", archive: "ERO",
    reference: "D/DU 1", collection: null, rights: null, about: null },
  downloadRights: "MEMBERS_DOWNLOAD", fileIds: ["99999999-9999-4999-8999-999999999999"],
  updatedAt: "2026-12-29T12:00:00Z", publicDisplayRights: "UNKNOWN", publicDisplayEvidence: null,
  ...overrides,
});
const allowedFile = { id: "99999999-9999-4999-8999-999999999999", recordId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  fileName: "map.jpg", mimeType: "image/jpeg", byteLength: 100, sha256: "a".repeat(64),
  r2Key: "maps/x/map.jpg", rightsStatus: "allowed", sequence: 0 };

test("eligibility: all-pass PASS with 60s expiry; unknowns HOLD", () => {
  const pass = eligibility.evaluateEligibility(mapRecord(), [allowedFile], false, 3,
    new Date("2026-12-29T12:00:00Z"));
  assert.equal(pass.verdict, "PASS");
  assert.equal(pass.expiresAt, "2026-12-29T12:01:00.000Z");
  const hold = eligibility.evaluateEligibility(
    mapRecord({ downloadRights: "PRIVATE" }), [], true, 3);
  assert.equal(hold.verdict, "HOLD");
  assert.ok(hold.reasons.includes("download_rights_private"));
  assert.ok(hold.reasons.includes("no_files"));
  assert.ok(hold.reasons.includes("possible_duplicate"));
});

/* Minimal stub DB interpreting only the statements operations.ts issues.
   The real apply is ONE CTE statement (transition+operation+audit atomic);
   this stub simulates its guard: APPROVE only when version matches and the
   record is eligible-shaped (not PRIVATE, title/place/archive/reference). */
function operationsDb() {
  const state = { record: mapRecord(), operations: new Map() };
  const db = {
    state,
    async query(sql, params = []) {
      if (sql.includes("WITH target AS")) {
        const [operationId, payloadHash, , , , expected, decision] = params;
        const r = state.record;
        const eligible = r.downloadRights !== "PRIVATE" && r.fields.title && r.fields.place &&
          r.fields.archive && r.fields.reference && r.status !== "PUBLISHED" && r.status !== "DELETED";
        let opState = "NO_EFFECT", targetVersion = r.version, appliedAt = null;
        if (decision === "APPROVE" && eligible && r.version === expected) {
          state.record = { ...r, status: "PUBLISHED", version: r.version + 1 };
          opState = "APPLIED"; targetVersion = state.record.version; appliedAt = new Date().toISOString();
        } else if (decision === "REJECT" && r.status === "NEEDS_REVIEW" && r.version === expected) {
          state.record = { ...r, status: "DRAFT", version: r.version + 1 };
          opState = "APPLIED"; targetVersion = state.record.version; appliedAt = new Date().toISOString();
        }
        state.operations.set(operationId, { operationId, payloadHash, state: opState, targetVersion, appliedAt });
        return [{ state: opState, targetVersion, appliedAt }];
      }
      if (sql.includes("FROM collections.admin_operations")) {
        const op = state.operations.get(params[0]);
        return op ? [op] : [];
      }
      throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
    },
  };
  return db;
}
const opInput = {
  heldItemId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", targetKind: "MAP",
  targetId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", expectedTargetVersion: 7,
  decision: "APPROVE", policyVersion: 3,
};
test("operations: approve applies once, replay same, payload mismatch 409", async () => {
  const db = operationsDb();
  const opId = "66666666-6666-4666-8666-666666666666";
  const first = await operations.applyOperation(db, opId, opInput);
  assert.equal(first.state, "APPLIED");
  assert.equal(first.targetVersion, 8);
  assert.equal(db.state.record.status, "PUBLISHED");
  const replay = await operations.applyOperation(db, opId, opInput);
  assert.equal(replay.replayed, true);
  const { replayed: _r, ...replayData } = replay;
  assert.deepEqual(replayData, first);
  assert.equal(db.state.record.version, 8, "no double transition");
  await assert.rejects(
    operations.applyOperation(db, opId, { ...opInput, decision: "REJECT" }),
    (e) => e.status === 409);
  const looked = await operations.lookupOperation(db, opId);
  assert.equal(looked.state, "APPLIED");
  assert.equal(await operations.lookupOperation(db, "77777777-7777-4777-8777-777777777777"), null);
});
test("operations: reject on draft proves NO_EFFECT at same version", async () => {
  const db = operationsDb();
  const result = await operations.applyOperation(db,
    "66666666-6666-4666-8666-666666666666", { ...opInput, decision: "REJECT" });
  assert.equal(result.state, "NO_EFFECT");
  assert.equal(result.targetVersion, 7);
  assert.equal(result.appliedAt, null);
});

function recordDb(record) {
  return {
    async query(sql) {
      if (sql.includes("FROM collections.admin_records")) {
        return [{ id: record.id, kind: record.kind, status: record.status, version: record.version,
          fields: record.fields, downloadRights: record.downloadRights,
          publicDisplayRights: record.publicDisplayRights,
          publicDisplayEvidence: record.publicDisplayEvidence ?? null,
          updatedAt: record.updatedAt, fileIds: record.fileIds }];
      }
      if (sql.includes("FROM collections.admin_files WHERE"))
        return [{ ...allowedFile, recordId: record.id }];
      throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
    },
  };
}
test("blurred preview: evidenced published serves webp no-store; unknown 404 no bytes", async () => {
  const bucket = { get: async () => ({ body: new TextEncoder().encode("blurred").buffer }),
    put: async () => {}, delete: async () => {} };
  const evidenced = mapRecord({ status: "PUBLISHED", publicDisplayRights: "EVIDENCED",
    publicDisplayEvidence: "ERO public-domain note" });
  const ok = await service.publicBlurred(evidenced.id)(
    new Request("https://x.test/api/public/maps/x/blurred-preview"), {},
    { db: recordDb(evidenced), bucket });
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("content-type"), "image/webp");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const unknown = mapRecord({ status: "PUBLISHED", publicDisplayRights: "UNKNOWN" });
  const denied = await service.publicBlurred(unknown.id)(
    new Request("https://x.test/api/public/maps/x/blurred-preview"), {},
    { db: recordDb(unknown), bucket });
  assert.equal(denied.status, 404);
  assert.ok(!(await denied.text()).includes("blurred"));
});
test("guest direct map file request is 401 with no bytes; public list without DB is 503", async () => {
  const denied = await service.memberMapFile("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "download")(
    new Request("https://x.test/api/maps/x/download"), {}, { db: null, bucket: null });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).error.code, "unauthenticated");
  const list = await service.publicList("MAP")(
    new Request("https://x.test/api/public/maps"), {}, { db: null });
  assert.equal(list.status, 503);
});
test("admin list without assertion is 401 (fixture shape)", async () => {
  const res = await service.adminList("WILL")(
    new Request("https://x.test/api/admin/wills"), {}, { db: null });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error.code, "unauthenticated");
  assert.ok(body.requestId);
});

/* ---- Repair round 1 regressions ---- */
const uploads = await import("../../src/lib/admin/uploads.ts");
const records = await import("../../src/lib/admin/records.ts");

test("null / scalar assertion is 401, never 503", async () => {
  for (const payload of ["null", "42", '"x"', "[]"]) {
    const header = b64url(payload);
    const signature = b64url(createHmac("sha256", SECRET).update(`v1.${header}`).digest());
    await assert.rejects(
      auth.verifyAdminActor(new Request("https://x.test/", {
        headers: { "x-essex-admin-assertion": header, "x-essex-admin-signature": signature },
      }), env, "CATALOGUE_WRITE", okDeps),
      (e) => e.status === 401);
  }
});

test("role matrix: stats/eligibility/decision are studio-service-only", async () => {
  assert.equal(auth.roleAllowedForAction("STATS_READ", "ADMIN", "USER", null), false);
  assert.equal(auth.roleAllowedForAction("STATS_READ", "ADMIN", "USER", "studio"), true);
  assert.equal(auth.roleAllowedForAction("ELIGIBILITY_EVALUATE", "EDITOR", "MUSE", "studio"), false);
  assert.equal(auth.roleAllowedForAction("DECISION_APPLY", "EDITOR", "USER", null), false);
  assert.equal(auth.roleAllowedForAction("CATALOGUE_WRITE", "EDITOR", "USER", null), true);
  assert.equal(auth.roleAllowedForAction("CATALOGUE_EXPORT", "EDITOR", "MUSE", null), false);
  // End to end: a normal Editor assertion cannot read stats.
  await assert.rejects(
    auth.verifyAdminActor(assertionRequest({}, "STATS_READ"), env, "STATS_READ", okDeps),
    (e) => e.status === 403);
  const actor = await auth.verifyAdminActor(
    assertionRequest({ service: "studio", grant: "ADMIN" }, "STATS_READ"), env, "STATS_READ",
    { claimNonce: async () => true, authorize: async () => ({ allowed: true, role: "ADMIN", grantVersion: 1 }) });
  assert.equal(actor.service, "studio");
});

test("eligibility: evidence/conflict checks hold", () => {
  const noEvidence = eligibility.evaluateEligibility(
    mapRecord({ publicDisplayRights: "EVIDENCED", publicDisplayEvidence: null }), [allowedFile], false, 1);
  assert.ok(noEvidence.reasons.includes("public_display_evidence_missing"));
  const conflict = eligibility.evaluateEligibility(
    mapRecord({ publicDisplayRights: "UNKNOWN", publicDisplayEvidence: "note" }), [allowedFile], false, 1);
  assert.ok(conflict.reasons.includes("public_display_evidence_conflict"));
  const mixed = eligibility.evaluateEligibility(mapRecord(),
    [allowedFile, { ...allowedFile, id: "88888888-8888-4888-8888-888888888888", rightsStatus: "unknown" }], false, 1);
  assert.ok(mixed.reasons.includes("file_rights_conflict"));
  const noRef = eligibility.evaluateEligibility(
    mapRecord({ fields: { ...mapRecord().fields, reference: null } }), [allowedFile], false, 1);
  assert.ok(noRef.reasons.includes("missing_archive_or_reference"));
});

test("operations: APPROVE of PRIVATE record is NO_EFFECT, not published", async () => {
  const db = operationsDb();
  db.state.record = mapRecord({ downloadRights: "PRIVATE" });
  const result = await operations.applyOperation(db,
    "66666666-6666-4666-8666-666666666666", opInput);
  assert.equal(result.state, "NO_EFFECT");
  assert.equal(db.state.record.status, "DRAFT");
  const replay = await operations.applyOperation(db,
    "66666666-6666-4666-8666-666666666666", opInput);
  assert.equal(replay.replayed, true);
  assert.equal(replay.state, "NO_EFFECT");
});

test("audit failures propagate, never swallowed", async () => {
  const db = { query: async () => { throw new Error("audit down"); } };
  await assert.rejects(
    records.audit(db, "USER", "u1", "admin.maps.updated", "MAP",
      "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "SUCCESS", null, "req-1", { a: 1 }, { a: 2 }),
    /audit down/);
});

test("idempotency reservation: pending/conflict/replay states", async () => {
  const rows = new Map();
  const db = { async query(sql, params) {
    const key = params.slice(0, 4).join("|");
    if (sql.includes("INSERT INTO collections.admin_idempotency")) {
      if (rows.has(key)) return [];
      rows.set(key, { state: "PENDING", payloadHash: params[4], status: null, body: null, etag: null });
      return [{ actor_id: params[0] }];
    }
    if (sql.includes("UPDATE collections.admin_idempotency")) {
      const r = rows.get(key); if (!r || r.state !== "PENDING") return [];
      Object.assign(r, { state: "COMPLETE", status: params[5], body: params[6], etag: params[7] });
      return [{ actor_id: params[0] }];
    }
    if (sql.includes("FROM collections.admin_idempotency")) {
      const r = rows.get(key); return r ? [r] : [];
    }
    throw new Error(sql.slice(0, 60));
  } };
  const args = [db, "actor", "POST", "/api/admin/maps", "44444444-4444-4444-8444-444444444444"];
  assert.equal((await records.reserveIdempotent(...args, "h1")).kind, "reserved");
  assert.equal((await records.reserveIdempotent(...args, "h1")).kind, "pending");
  assert.equal((await records.reserveIdempotent(...args, "h2")).kind, "conflict");
  await records.completeIdempotent(...args, "h1", 201, { data: { id: "x" } }, '"v1"');
  const replay = await records.reserveIdempotent(...args, "h1");
  assert.equal(replay.kind, "replay");
  assert.equal(replay.result.status, 201);
});

test("upload magic sniffing + bounded stream cap", async () => {
  assert.equal(uploads.sniffMagic("image/jpeg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), true);
  assert.equal(uploads.sniffMagic("image/jpeg", new Uint8Array([0x25, 0x50, 0x44, 0x46])), false);
  assert.equal(uploads.sniffMagic("application/pdf", new TextEncoder().encode("%PDF-1.7")), true);
  assert.equal(uploads.sniffMagic("image/png",
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  const big = new Request("https://x.test/up", { method: "PUT", body: new Uint8Array(100) });
  await assert.rejects(uploads.readBounded(big, 10), (e) => e.status === 422);
  const declared = new Request("https://x.test/up", {
    method: "PUT", body: "x", headers: { "content-length": String(26 * 1024 * 1024) } });
  await assert.rejects(uploads.readBounded(declared, 100), (e) => e.status === 413);
});

test("putUploadContent: UPLOADED cannot be overwritten; bad magic 415", async () => {
  const bucket = { get: async () => null, put: async () => {}, delete: async () => {} };
  const db = { query: async () => { throw new Error("must not reach DB"); } };
  const uploaded = { id: "99999999-9999-4999-8999-999999999999",
    recordId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", version: 2, status: "UPLOADED",
    fileName: "map.jpg", mimeType: "image/jpeg", byteLength: 4, sha256: "a".repeat(64),
    stagingKey: "k", fileId: null, expiresAt: new Date(Date.now() + 60000).toISOString() };
  await assert.rejects(
    uploads.putUploadContent(db, bucket, uploaded, new Uint8Array([0xff, 0xd8, 0xff, 0]).buffer, "image/jpeg", 2),
    (e) => e.status === 409);
  await assert.rejects(
    uploads.putUploadContent(db, bucket, { ...uploaded, status: "STAGED", version: 1 },
      new TextEncoder().encode("%PDF").buffer, "image/jpeg", 1),
    (e) => e.status === 415);
});

function serviceDb(record, files = [allowedFile]) {
  const state = { record };
  return { state, async query(sql, params = []) {
    if (sql.includes("admin_idempotency")) return [{ actor_id: "a" }];
    if (sql.includes("WITH upd AS")) {
      if (state.record.version !== params[1]) return [];
      state.record = { ...state.record, status: params[2], version: state.record.version + 1 };
      return [{ id: state.record.id }];
    }
    if (sql.includes("SELECT 1 FROM collections.admin_records")) return [];
    if (sql.includes("FROM collections.admin_files WHERE")) return files;
    if (sql.includes("FROM collections.admin_records")) {
      const r = state.record;
      return [{ id: r.id, kind: r.kind, status: r.status, version: r.version, fields: r.fields,
        downloadRights: r.downloadRights, publicDisplayRights: r.publicDisplayRights,
        publicDisplayEvidence: r.publicDisplayEvidence ?? null,
        updatedAt: r.updatedAt, fileIds: r.fileIds }];
    }
    if (sql.includes("INSERT INTO collections.admin_audit")) return [];
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  } };
}
function publishRequest(extraHeaders = {}) {
  const req = assertionRequest({}, "CATALOGUE_PUBLISH");
  const headers = new Headers(req.headers);
  headers.set("if-match", '"v7"');
  headers.set("idempotency-key", "44444444-4444-4444-8444-444444444444");
  for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
  return new Request("https://x.test/api/admin/maps/eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee/publish",
    { method: "POST", headers, body: "{}" });
}
test("publish re-runs eligibility: PRIVATE/no-file HOLD 409, eligible publishes", async () => {
  const heldDb = serviceDb(mapRecord({ downloadRights: "PRIVATE" }), []);
  const held = await service.adminTransition("MAP", heldDb.state.record.id, "publish")(
    publishRequest(), env, { db: heldDb, ...okDeps });
  assert.equal(held.status, 409);
  assert.equal((await held.json()).error.code, "eligibility_hold");
  assert.equal(heldDb.state.record.status, "DRAFT");
  const okDb = serviceDb(mapRecord());
  const ok = await service.adminTransition("MAP", okDb.state.record.id, "publish")(
    publishRequest(), env, { db: okDb, ...okDeps });
  assert.equal(ok.status, 200);
  assert.equal(okDb.state.record.status, "PUBLISHED");
});
test("admin write cross-origin is 403 CSRF", async () => {
  const db = serviceDb(mapRecord());
  const res = await service.adminTransition("MAP", db.state.record.id, "publish")(
    publishRequest({ origin: "https://evil.test" }), env, { db, ...okDeps });
  assert.equal(res.status, 403);
  assert.equal(db.state.record.status, "DRAFT");
});

test("guest metadata never includes PRIVATE; admin GET returns assets+rights", async () => {
  const priv = mapRecord({ status: "PUBLISHED", downloadRights: "PRIVATE" });
  const db = serviceDb(priv);
  const got = await service.publicGet("MAP", priv.id)(
    new Request("https://x.test/api/public/maps/x"), {}, { db });
  assert.equal(got.status, 404);
  const adminReq = assertionRequest({}, "CATALOGUE_READ");
  const admin = await service.adminGet("MAP", priv.id)(
    new Request("https://x.test/api/admin/maps/x", { headers: adminReq.headers }),
    env, { db: serviceDb(priv), ...okDeps });
  assert.equal(admin.status, 200);
  const data = (await admin.json()).data;
  assert.equal(data.publicDisplayRights, "UNKNOWN");
  assert.ok("publicDisplayEvidence" in data);
  assert.equal(data.assets[0].fileName, "map.jpg");
  assert.ok(!JSON.stringify(data).includes("maps/x/map.jpg"), "no R2 key");
});

const IDENTITY_VALUE = ["test", "only", "identity", "value"].join("-");
function memberRequest() {
  const now = Math.floor(Date.now() / 1000);
  const claims = { sub: "member-1", role: "member", aud: "collections-wills",
    iat: now, exp: now + 60, nonce: "nonce-1234567890abcdef" };
  const header = b64url(JSON.stringify(claims));
  const signature = b64url(createHmac("sha256", IDENTITY_VALUE).update(`v1.${header}`).digest());
  return new Request("https://x.test/api/maps/x/download", {
    headers: { "x-essex-identity": header, "x-essex-signature": signature } });
}
test("member PRIVATE and VIEW_ONLY download denied 403, view allowed shape", async () => {
  const bucket = { get: async () => ({ body: new Uint8Array([1, 2]).buffer }),
    put: async () => {}, delete: async () => {} };
  const memberEnv = { COLLECTIONS_IDENTITY_HMAC_SECRET: IDENTITY_VALUE };
  const deps = (record) => ({ db: serviceDb(record), bucket, claimNonce: async () => true });
  const priv = mapRecord({ status: "PUBLISHED", downloadRights: "PRIVATE" });
  assert.equal((await service.memberMapFile(priv.id, "image")(memberRequest(), memberEnv, deps(priv))).status, 403);
  assert.equal((await service.memberMapFile(priv.id, "download")(memberRequest(), memberEnv, deps(priv))).status, 403);
  const viewOnly = mapRecord({ status: "PUBLISHED", downloadRights: "VIEW_ONLY" });
  assert.equal((await service.memberMapFile(viewOnly.id, "download")(memberRequest(), memberEnv, deps(viewOnly))).status, 403);
  assert.equal((await service.memberMapFile(viewOnly.id, "image")(memberRequest(), memberEnv, deps(viewOnly))).status, 200);
});

/* ---- Repair round 2 regressions ---- */
const contracts = await import("../../src/lib/admin/contracts.ts");

function adminRequest(action, path, { method = "POST", body, headers = {}, grant } = {}) {
  const req = assertionRequest(grant ? { grant } : {}, action);
  const h = new Headers(req.headers);
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Request(`https://x.test${path}`, {
    method, headers: h, body: body === undefined ? undefined : JSON.stringify(body),
  });
}
const IDEM = { "idempotency-key": "44444444-4444-4444-8444-444444444444" };
const recordRow = (r) => ({
  id: r.id, kind: r.kind, status: r.status, version: r.version, fields: r.fields,
  downloadRights: r.downloadRights, publicDisplayRights: r.publicDisplayRights,
  publicDisplayEvidence: r.publicDisplayEvidence ?? null,
  updatedAt: r.updatedAt, fileIds: r.fileIds,
});

test("export: csv/json shapes, status filter, limit and bad params", async () => {
  const row = recordRow(mapRecord({ status: "PUBLISHED" }));
  const mkDb = (rows) => ({ captured: [], async query(sql, params = []) {
    this.captured.push({ sql, params });
    if (sql.includes("FROM collections.admin_records r")) return rows;
    throw new Error(sql.slice(0, 60));
  } });
  const req = (qs) => adminRequest("CATALOGUE_EXPORT", `/api/admin/exports/maps${qs}`,
    { method: "GET", grant: "ADMIN" });
  const csvDb = mkDb([row]);
  const csv = await service.adminExport("MAP")(req("?format=csv&status=PUBLISHED"), env,
    { db: csvDb, ...okDeps });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  assert.match(csv.headers.get("content-disposition"), /maps-export\.csv/);
  const csvText = await csv.text();
  assert.ok(csvText.startsWith("id,status,title,"));
  assert.ok(csvText.includes("Synthetic map"));
  assert.equal(csvDb.captured[0].params[2], "PUBLISHED");
  const json = await service.adminExport("MAP")(req("?format=json"), env,
    { db: mkDb([row]), ...okDeps });
  const jsonBody = await json.json();
  assert.equal(jsonBody.schemaVersion, 1);
  assert.equal(jsonBody.items[0].title, "Synthetic map");
  assert.ok(!("fileIds" in jsonBody.items[0]));
  const over = await service.adminExport("MAP")(req(""), env,
    { db: mkDb(Array(contracts.EXPORT_MAX_ROWS + 1).fill(row)), ...okDeps });
  assert.equal(over.status, 422);
  assert.equal((await over.json()).error.code, "export_limit_exceeded");
  assert.equal((await service.adminExport("MAP")(req("?format=xml"), env,
    { db: mkDb([]), ...okDeps })).status, 422);
  assert.equal((await service.adminExport("MAP")(req("?bogus=1"), env,
    { db: mkDb([]), ...okDeps })).status, 400);
});

function createDb({ duplicate = false, existingFiles = [], failUnique = false } = {}) {
  return { async query(sql, params = []) {
    if (sql.includes("admin_idempotency")) return [{ actor_id: "a" }];
    if (sql.includes("SELECT 1 FROM collections.admin_records")) return duplicate ? [{ "?column?": 1 }] : [];
    if (sql.includes("FROM collections.admin_files")) return existingFiles;
    if (sql.includes("INSERT INTO collections.admin_records")) {
      if (failUnique) { const e = new Error("duplicate key value"); e.code = "23505"; throw e; }
      return [recordRow(mapRecord({ status: "DRAFT", version: 1, fileIds: [] }))];
    }
    throw new Error(sql.slice(0, 60));
  } };
}
const createBody = (extra = {}) => ({
  fields: { title: "Synthetic map", place: "Essex", archive: "ERO", reference: "D/DU 1" },
  downloadRights: "MEMBERS_DOWNLOAD", ...extra,
});
test("create: duplicate 409, fileIds unknown 422 / attached 409, 23505 mapped", async () => {
  const post = (db, body) => service.adminCreate("MAP")(
    adminRequest("CATALOGUE_WRITE", "/api/admin/maps", { body, headers: IDEM }),
    env, { db, ...okDeps });
  const dup = await post(createDb({ duplicate: true }), createBody());
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).error.code, "duplicate_record");
  const unknown = await post(createDb(), createBody(
    { fileIds: ["88888888-8888-4888-8888-888888888888"] }));
  assert.equal(unknown.status, 422);
  const attached = await post(createDb({ existingFiles: [allowedFile] }), createBody(
    { fileIds: [allowedFile.id] }));
  assert.equal(attached.status, 409);
  assert.equal((await attached.json()).error.code, "duplicate_record");
  const raced = await post(createDb({ failUnique: true }), createBody());
  assert.equal(raced.status, 409);
  assert.equal((await raced.json()).error.code, "duplicate_record");
  const ok = await post(createDb(), createBody({ fileIds: [] }));
  assert.equal(ok.status, 201);
});

function patchDb(record, { duplicate = false, failUnique = false } = {}) {
  const state = { record, reorderSql: null };
  return { state, async query(sql, params = []) {
    if (sql.includes("SELECT 1 FROM collections.admin_records")) return duplicate ? [{ x: 1 }] : [];
    if (sql.includes("WITH upd AS")) {
      state.reorderSql = sql;
      if (failUnique) { const e = new Error("duplicate key value"); e.code = "23505"; throw e; }
      if (state.record.version !== params[1]) return [];
      state.record = { ...state.record, version: state.record.version + 1,
        fields: JSON.parse(params[2]) };
      return [{ id: state.record.id }];
    }
    if (sql.includes("FROM collections.admin_records")) return [recordRow(state.record)];
    if (sql.includes("INSERT INTO collections.admin_audit")) return [];
    throw new Error(sql.slice(0, 60));
  } };
}
test("patch: fileIds reorder swaps, wrong set 422, duplicate 409 incl 23505", async () => {
  const f1 = "99999999-9999-4999-8999-999999999999";
  const f2 = "88888888-8888-4888-8888-888888888888";
  const rec = mapRecord({ fileIds: [f1, f2] });
  const patch = (db, body) => service.adminPatch("MAP", rec.id)(
    adminRequest("CATALOGUE_WRITE", `/api/admin/maps/${rec.id}`,
      { method: "PATCH", body, headers: { "if-match": '"v7"' } }),
    env, { db, ...okDeps });
  const db = patchDb(rec);
  const swapped = await patch(db, { fileIds: [f2, f1] });
  assert.equal(swapped.status, 200);
  assert.ok(db.state.reorderSql.includes("sequence = ord.pos - 1"), "reorder in update statement");
  assert.equal((await patch(patchDb(rec), { fileIds: [f1] })).status, 422);
  assert.equal((await patch(patchDb(rec), { fileIds: [f1, f1] })).status, 422);
  const dup = await patch(patchDb(rec, { duplicate: true }),
    { fields: { archive: "ERO", reference: "D/DU 2" } });
  assert.equal(dup.status, 409);
  assert.equal((await dup.json()).error.code, "duplicate_record");
  const raced = await patch(patchDb(rec, { failUnique: true }),
    { fields: { reference: "D/DU 3" } });
  assert.equal(raced.status, 409);
  assert.equal((await raced.json()).error.code, "duplicate_record");
});

function fileRightsDb(record, files) {
  const state = { record, files, updateSql: null };
  return { state, async query(sql, params = []) {
    if (sql.includes("rights_status = $4")) {
      state.updateSql = sql;
      if (state.record.version !== params[1]) return [];
      state.record = { ...state.record, version: state.record.version + 1 };
      return [{ id: params[2], recordId: params[0], rightsStatus: params[3],
        rightsEvidence: params[4], recordVersion: state.record.version }];
    }
    if (sql.includes("FROM collections.admin_files WHERE")) return state.files;
    if (sql.includes("FROM collections.admin_records")) return [recordRow(state.record)];
    if (sql.includes("INSERT INTO collections.admin_audit")) return [];
    throw new Error(sql.slice(0, 60));
  } };
}
test("file rights PATCH: evidence required, success bumps+audit, published downgrade 409", async () => {
  const unknownFile = { ...allowedFile, rightsStatus: "unknown", rightsEvidence: null };
  const rec = mapRecord();
  const patch = (db, body, version = 7) => service.adminFilePatch("MAP", rec.id, unknownFile.id)(
    adminRequest("CATALOGUE_WRITE", `/api/admin/maps/${rec.id}/files/${unknownFile.id}`,
      { method: "PATCH", body, headers: { "if-match": `"v${version}"` } }),
    env, { db, ...okDeps });
  assert.equal((await patch(fileRightsDb(rec, [unknownFile]),
    { rightsStatus: "allowed" })).status, 422);
  const db = fileRightsDb(rec, [unknownFile]);
  const ok = await patch(db, { rightsStatus: "allowed", rightsEvidence: "ERO licence note 2026" });
  assert.equal(ok.status, 200);
  const data = (await ok.json()).data;
  assert.equal(data.rightsStatus, "allowed");
  assert.equal(data.rightsEvidence, "ERO licence note 2026");
  assert.equal(data.version, 8);
  assert.ok(db.state.updateSql.includes("admin_audit"), "audit in same statement");
  assert.ok(db.state.updateSql.includes("status <> 'PUBLISHED'"), "published guard in SQL");
  const published = mapRecord({ status: "PUBLISHED" });
  const down = await patch(fileRightsDb(published, [allowedFile]),
    { rightsStatus: "restricted", rightsEvidence: "withdrawn by archive" });
  assert.equal(down.status, 409);
  assert.equal((await down.json()).error.code, "invalid_status_transition");
  assert.equal((await patch(fileRightsDb(rec, [unknownFile]),
    { rightsStatus: "restricted" }, 6)).status, 409);
  const missing = await service.adminFilePatch("MAP", rec.id,
    "77777777-7777-4777-8777-777777777777")(
    adminRequest("CATALOGUE_WRITE", "/api/admin/maps/x/files/y",
      { method: "PATCH", body: { rightsStatus: "restricted" }, headers: { "if-match": '"v7"' } }),
    env, { db: fileRightsDb(rec, [unknownFile]), ...okDeps });
  assert.equal(missing.status, 404);
});

test("quota/sequence counters + cleanup decrement are in the SQL", async () => {
  const captured = [];
  const uploadRow = { id: "99999999-9999-4999-8999-999999999999",
    recordId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", version: 1, status: "STAGED",
    fileName: "map.jpg", mimeType: "image/jpeg", byteLength: 100, sha256: "a".repeat(64),
    stagingKey: "k", fileId: null, expiresAt: new Date(Date.now() + 60000).toISOString() };
  const stageDb = { query: async (sql) => { captured.push(sql); return [uploadRow]; } };
  await uploads.stageUpload(stageDb, mapRecord(), "actor",
    { fileName: "map.jpg", mimeType: "image/jpeg", byteLength: 100, sha256: "a".repeat(64) },
    uploadRow.id);
  assert.ok(captured[0].includes("reserved_bytes = reserved_bytes + $5::bigint"));
  assert.ok(captured[0].includes("reserved_bytes + $5::bigint <="));
  assert.ok(!captured[0].includes("sum(byte_length)"), "no snapshot aggregate quota");

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer;
  const sha = await uploads.sha256Hex(jpeg);
  const completeSql = [];
  const completeDb = { query: async (sql) => { completeSql.push(sql); return [{ version: 3 }]; } };
  const bucket = { get: async () => ({ body: jpeg }), put: async () => {}, delete: async () => {} };
  const done = await uploads.completeUpload(completeDb, bucket, mapRecord(),
    { ...uploadRow, status: "UPLOADED", version: 2, byteLength: 4, sha256: sha },
    sha, 2, "88888888-8888-4888-8888-888888888888");
  assert.equal(done.status, "COMPLETE");
  assert.ok(completeSql[0].includes("next_file_sequence = next_file_sequence + 1"));
  assert.ok(!completeSql[0].includes("max(sequence)"), "no snapshot aggregate sequence");

  const cleanupSql = [];
  const cleanupDb = { query: async (sql) => {
    cleanupSql.push(sql);
    return sql.includes("SELECT id, staging_key")
      ? [{ id: uploadRow.id, stagingKey: "k" }] : [{ n: 1 }];
  } };
  assert.equal(await uploads.cleanupExpiredUploads(cleanupDb, bucket, 50, uploadRow.recordId), 1);
  assert.ok(cleanupSql[1].includes("reserved_bytes = GREATEST(0, r.reserved_bytes - agg.total)"));
  assert.ok(cleanupSql[1].includes("status = 'EXPIRED'"), "expire+decrement one statement");
});

test("docx sniff requires OOXML parts; content replay is idempotent", async () => {
  const docxMime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  const enc = (s) => new TextEncoder().encode(s);
  // Real zip local file headers (30-byte fixed part + entry name).
  const zip = (...parts) => {
    const chunks = parts.map((name) => {
      const n = enc(name); const h = new Uint8Array(30 + n.length);
      h.set([0x50, 0x4b, 0x03, 0x04], 0);
      h[26] = n.length & 0xff; h[27] = n.length >> 8;
      h.set(n, 30); return h;
    });
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  };
  assert.equal(uploads.sniffMagic(docxMime,
    zip("[Content_Types].xml", "word/document.xml")), true);
  assert.equal(uploads.sniffMagic(docxMime, zip("[Content_Types].xml", "xl/workbook.xml")), false);
  assert.equal(uploads.sniffMagic(docxMime, zip("word/document.xml")), false);
  assert.equal(uploads.sniffMagic(docxMime, new Uint8Array([0x50, 0x4b, 0x03, 0x04])), false);
  // Part names mentioned only inside file contents are not zip entries.
  const mention = zip("readme.txt");
  const tail = enc("[Content_Types].xml word/document.xml");
  const forged = new Uint8Array(mention.length + tail.length);
  forged.set(mention); forged.set(tail, mention.length);
  assert.equal(uploads.sniffMagic(docxMime, forged), false);

  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer;
  const sha = await uploads.sha256Hex(jpeg);
  const session = { id: "99999999-9999-4999-8999-999999999999",
    recordId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", version: 2, status: "UPLOADED",
    fileName: "map.jpg", mimeType: "image/jpeg", byteLength: 4, sha256: sha,
    stagingKey: "k", fileId: null, expiresAt: new Date(Date.now() + 60000).toISOString() };
  let puts = 0; const audits = [];
  const bucket = { get: async () => null, put: async () => { puts++; }, delete: async () => {} };
  const db = { query: async (sql) => { audits.push(sql); return []; } };
  const replayed = await uploads.putUploadContent(db, bucket, session, jpeg, "image/jpeg", 1,
    { actorKind: "USER", actorId: "a", action: "admin.maps.upload_content",
      reason: null, requestId: "r", targetKind: "MAP" });
  assert.equal(replayed.version, 2);
  assert.equal(puts, 1, "missing object re-put on identical retry");
  assert.ok(audits[0].includes("'REPLAY'"));
  const different = new Uint8Array([0xff, 0xd8, 0xff, 0xe1]).buffer;
  await assert.rejects(
    uploads.putUploadContent(db, bucket, session, different, "image/jpeg", 2),
    (e) => e.status === 409);
});

test("idempotency PENDING lease SQL; public q DTO-only; member first allowed; blurred both axes", async () => {
  const sqls = [];
  const db = { query: async (sql) => { sqls.push(sql); return [{ actor_id: "a" }]; } };
  await records.reserveIdempotent(db, "a", "POST", "/p",
    "44444444-4444-4444-8444-444444444444", "h");
  assert.ok(sqls[0].includes("interval '5 minutes'"));
  await records.completeIdempotent(db, "a", "POST", "/p",
    "44444444-4444-4444-8444-444444444444", "h", 200, {}, null);
  assert.ok(sqls[1].includes("interval '1 day'"));

  let listSql = "";
  const listDb = { query: async (sql) => { listSql = sql; return []; } };
  await records.listRecords(listDb, "MAP",
    { cursor: null, limit: 20, q: "secret", status: "ALL" }, true);
  assert.ok(!listSql.includes("about"), "guest q never probes about");
  assert.ok(listSql.includes("fields->>'title'") && listSql.includes("fields->>'rights'"));
  await records.listRecords(listDb, "WILL",
    { cursor: null, limit: 20, q: "1857", status: "ALL" }, true);
  assert.ok(listSql.includes("fields->>'yearProved'") && !listSql.includes("about"));

  const unknownFirst = { ...allowedFile, id: "77777777-7777-4777-8777-777777777777",
    rightsStatus: "unknown", r2Key: "maps/x/unknown.jpg", sequence: 0 };
  const allowedSecond = { ...allowedFile, sequence: 1 };
  const published = mapRecord({ status: "PUBLISHED" });
  let servedKey = null;
  const bucket = { get: async (key) => { servedKey = key;
      return { body: new Uint8Array([1]).buffer }; },
    put: async () => {}, delete: async () => {} };
  const memberEnv = { COLLECTIONS_IDENTITY_HMAC_SECRET: IDENTITY_VALUE };
  const res = await service.memberMapFile(published.id, "image")(memberRequest(), memberEnv,
    { db: serviceDb(published, [unknownFirst, allowedSecond]), bucket,
      claimNonce: async () => true });
  assert.equal(res.status, 200);
  assert.equal(servedKey, allowedSecond.r2Key);

  let transform = null;
  const images = { input: () => ({ transform: (opts) => {
    transform = opts;
    return { output: async () => ({ response: () => new Response("webp") }) };
  } }) };
  const evidenced = mapRecord({ status: "PUBLISHED", publicDisplayRights: "EVIDENCED",
    publicDisplayEvidence: "ERO public-domain note" });
  const blurred = await service.publicBlurred(evidenced.id)(
    new Request("https://x.test/api/public/maps/x/blurred-preview"),
    { IMAGES: images }, { db: recordDb(evidenced), bucket });
  assert.equal(blurred.status, 200);
  assert.deepEqual(
    { width: transform.width, height: transform.height, fit: transform.fit },
    { width: 320, height: 320, fit: "scale-down" });
});
