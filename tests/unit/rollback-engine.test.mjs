import { test } from "node:test";
import assert from "node:assert/strict";
import { decideRollback, isDestructiveRollback, ROLLBACK_REASONS } from "../../scripts/ci/rollback-engine.mjs";

const base = { deploymentSha: "bad", stableVersion: { id: "v1", sha: "good" }, failureEvidence: { confirmed: true, transient: false }, databaseCompatible: true };

test("transient failure is not rollback evidence", () => assert.equal(decideRollback({ ...base, failureEvidence: { confirmed: false, transient: true } }).reason, ROLLBACK_REASONS.TRANSIENT));
test("newer successful deployment is protected", () => assert.equal(decideRollback({ ...base, newerSuccessfulDeployment: true }).reason, ROLLBACK_REASONS.NEWER_SUCCESS));
test("database incompatibility blocks application rollback", () => assert.equal(decideRollback({ ...base, databaseCompatible: false }).reason, ROLLBACK_REASONS.DB_INCOMPATIBLE));
test("missing stable version blocks rollback", () => assert.equal(decideRollback({ ...base, stableVersion: null }).reason, ROLLBACK_REASONS.NO_STABLE));
test("same failed deployment cannot be rolled back twice", () => assert.equal(decideRollback({ ...base, rollbackHistory: ["bad"] }).reason, ROLLBACK_REASONS.ALREADY_ATTEMPTED));
test("eligible decision identifies application version only", () => {
  const result = decideRollback(base);
  assert.equal(result.rollback, true);
  assert.equal(result.to, "v1");
  assert.equal(isDestructiveRollback(result), false);
});
test("destructive database/content operations are always identifiable", () => {
  assert.equal(isDestructiveRollback({ databaseRollback: true }), true);
  assert.equal(isDestructiveRollback({ contentDeletion: true }), true);
});
