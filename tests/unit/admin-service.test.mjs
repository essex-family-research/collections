import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

const auth = await import("../../src/lib/admin/auth.ts");
const service = await import("../../src/lib/admin/service.ts");
const eligibility = await import("../../src/lib/admin/eligibility.ts");
const operations = await import("../../src/lib/admin/operations.ts");

const SECRET = "test-only-assertion-secret";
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
  fields: { title: "Synthetic map", date: "1794", place: "Essex", archive: null,
    reference: null, collection: null, rights: null, about: null },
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

/* Minimal stub DB interpreting only the statements operations.ts issues. */
function operationsDb() {
  const state = { record: mapRecord(), operations: new Map() };
  const db = {
    state,
    async query(sql, params = []) {
      if (sql.includes("FROM collections.admin_operations")) {
        const op = state.operations.get(params[0]);
        return op ? [op] : [];
      }
      if (sql.includes("INSERT INTO collections.admin_operations")) {
        const [operationId, payloadHash, , , , , , , opState, targetVersion, appliedAt] = params;
        state.operations.set(operationId, { operationId, payloadHash, state: opState, targetVersion, appliedAt });
        return [];
      }
      if (sql.includes("UPDATE collections.admin_records")) {
        if (state.record.version !== params[1]) return [];
        state.record = { ...state.record, status: params[2], version: state.record.version + 1 };
        return [{ id: state.record.id }];
      }
      if (sql.includes("FROM collections.admin_records")) {
        const r = state.record;
        return [{ id: r.id, kind: r.kind, status: r.status, version: r.version, fields: r.fields,
          downloadRights: r.downloadRights, publicDisplayRights: r.publicDisplayRights,
          publicDisplayEvidence: null, updatedAt: r.updatedAt, fileIds: r.fileIds }];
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
  assert.deepEqual(replay, first);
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
          publicDisplayRights: record.publicDisplayRights, publicDisplayEvidence: null,
          updatedAt: record.updatedAt, fileIds: record.fileIds }];
      }
      if (sql.includes("FROM collections.admin_files")) return [];
      throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
    },
  };
}
test("blurred preview: evidenced published serves webp no-store; unknown 404 no bytes", async () => {
  const bucket = { get: async () => ({ body: new TextEncoder().encode("blurred").buffer }),
    put: async () => {}, delete: async () => {} };
  const evidenced = mapRecord({ status: "PUBLISHED", publicDisplayRights: "EVIDENCED" });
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
