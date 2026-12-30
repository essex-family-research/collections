import { test } from "node:test";
import assert from "node:assert/strict";

const C = await import("../../src/lib/admin/contracts.ts");

test("will/map field validation normalizes and rejects", () => {
  const will = C.validateWillFields({ surname: " Example ", firstName: "", yearProved: 1857 });
  assert.equal(will.surname, "Example");
  assert.equal(will.firstName, null);
  assert.equal(will.parish, null);
  assert.throws(() => C.validateWillFields({ surname: "" }), /surname is required/);
  assert.throws(() => C.validateWillFields({ surname: "A", yearProved: 999 }), /1000 to 2100/);
  assert.throws(() => C.validateWillFields({ surname: "A", bogus: 1 }), /Unknown field/);
  const map = C.validateMapFields({ title: "Synthetic map", date: "1794", place: "Essex" });
  assert.equal(map.archive, null);
  assert.deepEqual(C.validateMapFields({ title: "New" }, true), { title: "New" });
});

test("etag / If-Match / idempotency parsing", () => {
  assert.equal(C.etagOf(7), '"v7"');
  const req = (headers) => new Request("https://x.test/api/admin/maps/1", { headers });
  assert.equal(C.parseIfMatch(req({ "if-match": '"v7"' })), 7);
  assert.throws(() => C.parseIfMatch(req({})), (e) => e.status === 428 && e.code === "precondition_required");
  assert.throws(() => C.parseIfMatch(req({ "if-match": "v7" })), (e) => e.status === 400);
  assert.equal(C.requireIdempotencyKey(req({ "idempotency-key": "44444444-4444-4444-8444-444444444444" })),
    "44444444-4444-4444-8444-444444444444");
  assert.throws(() => C.requireIdempotencyKey(req({})), (e) => e.status === 400);
});

test("error envelope shapes for contract statuses", async () => {
  const cases = [
    [C.badRequest(), 400, "malformed_request"],
    [C.unauthenticated(), 401, "unauthenticated"],
    [C.forbidden(), 403, "forbidden"],
    [C.notFound(), 404, "not_found"],
    [C.versionConflict(7), 409, "version_conflict"],
    [C.payloadTooLarge(), 413, "payload_too_large"],
    [C.unsupportedMedia(), 415, "unsupported_media_type"],
    [C.invalidInput("bad"), 422, "invalid_input"],
    [C.preconditionRequired(), 428, "precondition_required"],
    [C.rateLimited(), 429, "rate_limited"],
    [C.dependencyUnavailable(), 503, "dependency_unavailable"],
  ];
  for (const [error, status, code] of cases) {
    const res = C.errorResponse(error, "req-1");
    assert.equal(res.status, status);
    const body = await res.json();
    assert.equal(body.error.code, code);
    assert.equal(body.requestId, "req-1");
    if (status === 429) assert.equal(res.headers.get("retry-after"), "30");
    if (code === "version_conflict") assert.equal(body.error.details.currentVersion, 7);
  }
});

test("list query bounds and cursor round-trip", () => {
  const q = C.parseListQuery(new URL("https://x.test/api/admin/wills?limit=20&q=Example&status=DRAFT"), true);
  assert.deepEqual(q, { cursor: null, limit: 20, q: "Example", status: "DRAFT" });
  assert.throws(() => C.parseListQuery(new URL("https://x.test/?limit=101"), true), /at most 100/);
  assert.throws(() => C.parseListQuery(new URL("https://x.test/?bogus=1"), true), /Unknown query/);
  assert.throws(() => C.parseListQuery(new URL("https://x.test/?status=DELETED"), true), /not a recognised/);
  const cursor = C.encodeCursor("2026-12-29T12:00:00Z", "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  assert.deepEqual(C.decodeCursor(cursor),
    { updatedAt: "2026-12-29T12:00:00Z", id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd" });
  assert.throws(() => C.decodeCursor("not-a-cursor!!"), /malformed/);
});

test("upload stage limits: 25 MiB, mime allowlist, checksum, filename", () => {
  const ok = { fileName: "sample.pdf", mimeType: "application/pdf", byteLength: 100, sha256: "a".repeat(64) };
  assert.deepEqual(C.validateUploadStage(ok), ok);
  assert.throws(() => C.validateUploadStage({ ...ok, byteLength: 26214401 }),
    (e) => e.status === 413 && e.code === "payload_too_large");
  assert.throws(() => C.validateUploadStage({ ...ok, mimeType: "image/gif" }), (e) => e.status === 415);
  assert.throws(() => C.validateUploadStage({ ...ok, sha256: "xyz" }), (e) => e.status === 422);
  assert.throws(() => C.validateUploadStage({ ...ok, fileName: "../evil.pdf" }), /path separators/);
});

test("csv export escapes formulas and quotes (RFC 4180)", () => {
  const record = {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "WILL", status: "PUBLISHED", version: 2,
    fields: { surname: "=Example", firstName: 'A,"lex', occupation: null, yearProved: 1857,
      parish: "Sample Parish", county: "Essex", archive: null, reference: null, about: null },
    downloadRights: "VIEW_ONLY", fileIds: [], updatedAt: "2026-12-29T12:00:00Z",
  };
  const csv = C.toCsv("WILL", [C.exportRow("WILL", record)]);
  assert.ok(csv.startsWith("id,status,surname,"));
  assert.ok(csv.includes("'=Example"));
  assert.ok(csv.includes('"A,""lex"'));
  assert.ok(csv.endsWith("\r\n"));
});

test("public DTOs omit file ids and carry preview state", () => {
  const record = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", kind: "MAP", status: "PUBLISHED", version: 8,
    fields: { title: "Synthetic map", date: "1794", place: "Essex", archive: null,
      reference: null, collection: null, rights: null, about: null },
    downloadRights: "PRIVATE", fileIds: ["99999999-9999-4999-8999-999999999999"],
    updatedAt: "2026-12-29T12:00:00Z",
  };
  const pub = C.toPublicMap(record, "PLACEHOLDER", null);
  assert.equal(pub.preview, "PLACEHOLDER");
  assert.ok(!("fileIds" in pub));
  assert.ok(!JSON.stringify(pub).includes("99999999"));
});

test("csv formula escaping covers tab/space/control bypasses", () => {
  const record = {
    id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", kind: "WILL", status: "PUBLISHED", version: 2,
    fields: { surname: "\t=cmd", firstName: " =cmd", occupation: "|cmd", yearProved: 1857,
      parish: "%cmd", county: "Essex", archive: null, reference: null, about: "\r@cmd" },
    downloadRights: "VIEW_ONLY", fileIds: [], updatedAt: "2026-12-29T12:00:00Z",
  };
  const csv = C.toCsv("WILL", [C.exportRow("WILL", record)]);
  for (const cell of ["'\t=cmd", "' =cmd", "'|cmd", "'%cmd"]) assert.ok(csv.includes(cell), cell);
});

test("cursor preserves microsecond precision", () => {
  const raw = "2026-12-29 12:00:00.123456+00";
  const cursor = C.encodeCursor(raw, "dddddddd-dddd-4ddd-8ddd-dddddddddddd");
  assert.equal(C.decodeCursor(cursor).updatedAt, raw);
});

test("upload stage byteLength bounded below", () => {
  const ok = { fileName: "sample.pdf", mimeType: "application/pdf", byteLength: 100, sha256: "a".repeat(64) };
  assert.throws(() => C.validateUploadStage({ ...ok, byteLength: 0 }), (e) => e.status === 422);
});

test("JSON body is bounded: oversize 413, normal object parses", async () => {
  const big = new Request("https://x.test/api/admin/maps", {
    method: "POST", body: JSON.stringify({ pad: "x".repeat(200 * 1024) }),
    headers: { "content-type": "application/json" },
  });
  await assert.rejects(C.parseJsonBody(big), (e) => e.status === 413);
  const ok = new Request("https://x.test/api/admin/maps", {
    method: "POST", body: JSON.stringify({ a: 1 }),
    headers: { "content-type": "application/json" },
  });
  assert.deepEqual(await C.parseJsonBody(ok), { a: 1 });
  const bad = new Request("https://x.test/", { method: "POST", body: "not json" });
  await assert.rejects(C.parseJsonBody(bad), (e) => e.status === 400);
});

test("file rights patch: allowed requires evidence, unknown clears it", () => {
  assert.throws(() => C.validateFileRightsPatch({ rightsStatus: "allowed" }),
    (e) => e.status === 422 && e.details.field === "rightsEvidence");
  assert.throws(() => C.validateFileRightsPatch({ rightsStatus: "allowed", rightsEvidence: "ok" }),
    /at least 10/);
  const ok = C.validateFileRightsPatch(
    { rightsStatus: "allowed", rightsEvidence: "ERO licence note 2026", reason: "checked" });
  assert.deepEqual(ok, { rightsStatus: "allowed", rightsEvidence: "ERO licence note 2026", reason: "checked" });
  assert.equal(C.validateFileRightsPatch({ rightsStatus: "unknown", rightsEvidence: "old note here" })
    .rightsEvidence, null);
  assert.throws(() => C.validateFileRightsPatch({ rightsStatus: "maybe" }), (e) => e.status === 422);
  assert.throws(() => C.validateFileRightsPatch({ rightsStatus: "restricted", bogus: 1 }), /Unknown field/);
});
