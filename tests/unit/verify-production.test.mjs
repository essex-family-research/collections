import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validateHealth,
  verifyProduction,
} from "../../scripts/ci/verify-production.mjs";

function result(status, body) { return { response: { status }, body }; }

const HEALTH_OK = { status: "ok", service: "collections", version: "0.0.1", commit: "abc1234" };

function mockFetch({ health = { status: 200, body: HEALTH_OK }, home = { status: 200 } } = {}) {
  const calls = [];
  return {
    calls,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("/api/health")) {
        return {
          status: health.status,
          text: async () => (health.body === null ? "" : JSON.stringify(health.body)),
        };
      }
      return { status: home.status, ok: home.status >= 200 && home.status < 300 };
    },
  };
}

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

test("verification fails closed when PRODUCTION_URL is missing", async () => {
  const report = await verifyProduction({ url: undefined, fetchImpl: async () => { throw new Error("must not be called"); } });
  assert.equal(report.ok, false);
  assert.match(report.errors[0], /PRODUCTION_URL is not configured/);
  assert.equal(report.attempts, 0);
});

test("verification requires both /api/health commit match and homepage 200", async () => {
  const good = mockFetch();
  const ok = await verifyProduction({
    url: "https://prod.example",
    expectedCommit: "abc1234",
    attempts: 1,
    intervalMs: 0,
    fetchImpl: good.fetchImpl,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.attempts, 1);
  assert.ok(good.calls.some((u) => u.endsWith("/api/health")));
  assert.ok(good.calls.includes("https://prod.example/"));

  const badHome = mockFetch({ home: { status: 500 } });
  const homeFail = await verifyProduction({
    url: "https://prod.example",
    expectedCommit: "abc1234",
    attempts: 1,
    intervalMs: 0,
    fetchImpl: badHome.fetchImpl,
  });
  assert.equal(homeFail.ok, false);
  assert.match(homeFail.errors[0], /homepage HTTP status is 500/);
});

test("verification fails on commit mismatch with bounded attempts", async () => {
  const mock = mockFetch();
  const report = await verifyProduction({
    url: "https://prod.example",
    expectedCommit: "deadbeef",
    attempts: 2,
    intervalMs: 0,
    sleep: async () => {},
    fetchImpl: mock.fetchImpl,
  });
  assert.equal(report.ok, false);
  assert.ok(report.errors.some((e) => /commit mismatch/.test(e)));
  assert.equal(report.attempts, 2);
});
