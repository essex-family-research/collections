import { test } from "node:test";
import assert from "node:assert/strict";
import { readiness, declaredWorkerName, mechanismChecks } from "../../scripts/ci/rollback.mjs";

test("declared Worker identity comes from cloudflare.config.ts", () => {
  assert.equal(declaredWorkerName(), "collections");
});

test("mechanism checks all hold", () => {
  assert.ok(Object.values(mechanismChecks()).every(Boolean));
});

test("readiness passes in mechanism mode without production credentials", async () => {
  const result = await readiness({ env: {} });
  assert.equal(result.ready, true);
  assert.equal(result.mode, "mechanism");
  assert.equal(result.configured, false);
  assert.match(result.liveActivation, /blocked/);
});

test("worker identity mismatch fails closed", async () => {
  const result = await readiness({ env: { CF_WORKER_NAME: "someone-elses-worker" } });
  assert.equal(result.ready, false);
  assert.match(result.reason, /mismatch/);
});

test("configured readiness verifies live Worker identity via API", async () => {
  const ok = await readiness({
    env: { CF_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "token" },
    fetchFn: async () => ({ ok: true, status: 200 }),
  });
  assert.equal(ok.ready, true);
  assert.equal(ok.mode, "live");

  const missing = await readiness({
    env: { CF_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "token" },
    fetchFn: async () => ({ ok: false, status: 404 }),
  });
  assert.equal(missing.ready, false);
  assert.match(missing.reason, /404/);
});
