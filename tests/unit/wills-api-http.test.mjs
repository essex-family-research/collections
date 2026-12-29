import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allowRequest,
  error,
  json,
  publicCatalogueEnabled,
} from "../../src/lib/wills/server/http.ts";
test("public success has bounded cache; errors are not cached", async () => {
  const ok = json({ items: [], nextCursor: null, total: 0 }, 60);
  assert.equal(ok.headers.get("Cache-Control"), "public, max-age=60");
  assert.equal((await ok.json()).total, 0);
  for (const [code, status] of [
    ["invalid_request", 400],
    ["rate_limited", 429],
    ["service_unavailable", 503],
  ]) {
    const res = error(code);
    assert.equal(res.status, status);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.equal((await res.json()).error.code, code);
  }
});
test("public catalogue requires an explicit enable flag, even when the DB is configured", () => {
  for (const value of [undefined, "", "false", "TRUE", "1"]) {
    assert.equal(
      publicCatalogueEnabled({
        WILLS_DATABASE_URL: "configured",
        WILLS_PUBLIC_CATALOGUE_ENABLED: value,
      }),
      false,
    );
  }
  assert.equal(
    publicCatalogueEnabled({ WILLS_PUBLIC_CATALOGUE_ENABLED: "true" }),
    true,
  );
});
test("isolate limiter rejects 61st request in a minute", () => {
  const ip = "test-limiter-" + Date.now();
  const now = 1000;
  for (let i = 0; i < 60; i++) assert.equal(allowRequest(ip, now), true);
  assert.equal(allowRequest(ip, now), false);
  assert.equal(allowRequest(ip, now + 60000), true);
});
