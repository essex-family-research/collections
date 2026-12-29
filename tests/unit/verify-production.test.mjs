import { test } from "node:test";
import assert from "node:assert/strict";
import { validateHealth } from "../../scripts/ci/verify-production.mjs";

function result(status, body) { return { response: { status }, body }; }

test("health validation accepts the Collections identity", () => {
  const checked = validateHealth(result(200, { status: "ok", service: "collections", version: "0.0.1", commit: "abc" }), { expectedCommit: "abc" });
  assert.equal(checked.ok, true);
});
test("health validation rejects wrong service and commit", () => {
  const checked = validateHealth(result(200, { status: "ok", service: "other", version: "0.0.1", commit: "old" }), { expectedCommit: "new" });
  assert.equal(checked.ok, false);
  assert.equal(checked.errors.length, 2);
});
test("health validation rejects non-200 responses", () => {
  assert.equal(validateHealth(result(503, null)).ok, false);
});
