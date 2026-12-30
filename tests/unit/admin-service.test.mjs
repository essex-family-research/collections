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
  const memberEnv = { WILLS_IDENTITY_HMAC_SECRET: IDENTITY_VALUE };
  const deps = (record) => ({ db: serviceDb(record), bucket, claimNonce: async () => true });
  const priv = mapRecord({ status: "PUBLISHED", downloadRights: "PRIVATE" });
  assert.equal((await service.memberMapFile(priv.id, "image")(memberRequest(), memberEnv, deps(priv))).status, 403);
  assert.equal((await service.memberMapFile(priv.id, "download")(memberRequest(), memberEnv, deps(priv))).status, 403);
  const viewOnly = mapRecord({ status: "PUBLISHED", downloadRights: "VIEW_ONLY" });
  assert.equal((await service.memberMapFile(viewOnly.id, "download")(memberRequest(), memberEnv, deps(viewOnly))).status, 403);
  assert.equal((await service.memberMapFile(viewOnly.id, "image")(memberRequest(), memberEnv, deps(viewOnly))).status, 200);
});
