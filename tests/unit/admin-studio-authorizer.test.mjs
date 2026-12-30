import { test } from "node:test";
import assert from "node:assert/strict";

const auth = await import("../../src/lib/admin/auth.ts");

/* Synthetic credentials only (never a literal secret): same join style as
   the other admin tests so a security scan sees a constructed test value. */
const CREDENTIAL = ["test", "only", "studio", "credential", "value"].join("-");
const SHORT_CREDENTIAL = ["short", "cred"].join("-");
assert.ok(CREDENTIAL.length >= 16 && SHORT_CREDENTIAL.length < 16);

const actor = {
  assertionId: "66666666-6666-4666-8666-666666666666", actorKind: "USER",
  actorId: "11111111-1111-4111-8111-111111111111", grant: "EDITOR",
  grantVersion: 3, service: null,
};
const okBody = () => new Response(
  JSON.stringify({ data: { allowed: true, role: "EDITOR", grantVersion: 3 } }),
  { status: 200, headers: { "Content-Type": "application/json" } });

function bindingStub(response = okBody()) {
  const calls = [];
  return {
    calls,
    fetch: async (url, init) => { calls.push({ url, init }); return response; },
  };
}
function statusResponse(status) {
  return new Response(JSON.stringify({ error: { code: "x" } }), {
    status, headers: { "Content-Type": "application/json" },
  });
}
const noOldHeader = (headers) =>
  assert.ok(!("x-essex-service-credential" in headers),
    "must not send the removed x-essex-service-credential header");

test("binding path: POST authorize with x-internal-secret, never the old header", async () => {
  const stub = bindingStub();
  const authorize = auth.studioAuthorizer({ STUDIO: stub, STUDIO_SERVICE_CREDENTIAL: CREDENTIAL });
  const result = await authorize(actor, "CATALOGUE_WRITE");
  assert.equal(result.allowed, true);
  assert.equal(result.role, "EDITOR");
  assert.equal(stub.calls.length, 1);
  const { url, init } = stub.calls[0];
  assert.equal(url, "https://studio.internal/api/admin/authorize");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["x-internal-secret"], CREDENTIAL);
  noOldHeader(init.headers);
  const body = JSON.parse(init.body);
  assert.equal(body.requiredAction, "CATALOGUE_WRITE");
  assert.equal(body.actorId, actor.actorId);
});

test("URL path: stubbed global fetch sends x-internal-secret, not the old header", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return okBody(); };
  try {
    const authorize = auth.studioAuthorizer({
      STUDIO_AUTHORIZE_URL: "https://studio.example/api/admin/authorize",
      STUDIO_SERVICE_CREDENTIAL: CREDENTIAL,
    });
    const result = await authorize(actor, "CATALOGUE_READ");
    assert.equal(result.allowed, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://studio.example/api/admin/authorize");
    assert.equal(calls[0].init.headers["x-internal-secret"], CREDENTIAL);
    noOldHeader(calls[0].init.headers);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("missing credential fails closed before any fetch (binding and URL envs)", async () => {
  const stub = bindingStub();
  const originalFetch = globalThis.fetch;
  let globalCalled = false;
  globalThis.fetch = async (...args) => { globalCalled = true; return okBody(...args); };
  try {
    const withBinding = auth.studioAuthorizer({ STUDIO: stub });
    await assert.rejects(withBinding(actor, "CATALOGUE_WRITE"), /not configured/);
    assert.equal(stub.calls.length, 0, "binding fetch must not run without credential");
    const urlOnly = auth.studioAuthorizer({
      STUDIO_AUTHORIZE_URL: "https://studio.example/api/admin/authorize",
    });
    await assert.rejects(urlOnly(actor, "CATALOGUE_WRITE"), /not configured/);
    assert.equal(globalCalled, false, "global fetch must not run without credential");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("short (<16) credential fails closed before any fetch (binding and URL envs)", async () => {
  const stub = bindingStub();
  const originalFetch = globalThis.fetch;
  let globalCalled = false;
  globalThis.fetch = async (...args) => { globalCalled = true; return okBody(...args); };
  try {
    const withBinding = auth.studioAuthorizer({
      STUDIO: stub, STUDIO_SERVICE_CREDENTIAL: SHORT_CREDENTIAL,
    });
    await assert.rejects(withBinding(actor, "CATALOGUE_WRITE"), /not configured/);
    assert.equal(stub.calls.length, 0, "binding fetch must not run with short credential");
    const urlOnly = auth.studioAuthorizer({
      STUDIO_AUTHORIZE_URL: "https://studio.example/api/admin/authorize",
      STUDIO_SERVICE_CREDENTIAL: SHORT_CREDENTIAL,
    });
    await assert.rejects(urlOnly(actor, "CATALOGUE_WRITE"), /not configured/);
    assert.equal(globalCalled, false, "global fetch must not run with short credential");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("403 from studio maps to {allowed:false}; 401/503 throw (fail-closed)", async () => {
  const denied = auth.studioAuthorizer({
    STUDIO: bindingStub(statusResponse(403)), STUDIO_SERVICE_CREDENTIAL: CREDENTIAL,
  });
  const result = await denied(actor, "CATALOGUE_WRITE");
  assert.deepEqual(result, { allowed: false, role: null, grantVersion: null });
  for (const status of [401, 503]) {
    const failing = auth.studioAuthorizer({
      STUDIO: bindingStub(statusResponse(status)), STUDIO_SERVICE_CREDENTIAL: CREDENTIAL,
    });
    await assert.rejects(failing(actor, "CATALOGUE_WRITE"),
      (e) => e.message === `studio authorize ${status}`);
  }
});
