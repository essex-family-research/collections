import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const docs = await import("../../src/lib/api-docs/docs.ts");
const spec = JSON.parse(
  readFileSync(new URL("../../src/lib/api-docs/openapi.json", import.meta.url), "utf8"));

const SECRET = ["test", "only", "assertion", "value"].join("-");
const env = { COLLECTIONS_ADMIN_ASSERTION_SECRET: SECRET };
const b64url = (buf) => Buffer.from(buf).toString("base64url");
let nonceSeq = 0;
function assertionRequest(overrides = {}, url = "https://x.test/api/docs/openapi.json") {
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    assertionId: "66666666-6666-4666-8666-666666666666", actorKind: "USER",
    actorId: "11111111-1111-4111-8111-111111111111", grant: "ADMIN", grantVersion: 3,
    action: "CATALOGUE_READ", aud: "collections-admin-v1", iat: now, exp: now + 60,
    nonce: `nonce-docs-${++nonceSeq}-1234567890`, ...overrides,
  };
  const header = b64url(JSON.stringify(claims));
  const signature = b64url(createHmac("sha256", SECRET).update(`v1.${header}`).digest());
  return new Request(url, {
    headers: { "x-essex-admin-assertion": header, "x-essex-admin-signature": signature },
  });
}
const depsFor = (role) => ({
  claimNonce: async () => true,
  authorize: async () => ({ allowed: role !== null, role, grantVersion: 3 }),
});
const SPEC_MARKER = "Collections API";

test("api docs spec: guest blocked 401 with no spec bytes", async () => {
  const res = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json"), env, spec, depsFor("ADMIN"));
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  const body = await res.text();
  assert.ok(!body.includes(SPEC_MARKER) && !body.includes("openapi"));
});

test("api docs spec: member ticket blocked, EDITOR grant allowed, Muse/service blocked 403", async () => {
  // Legacy member identity headers never authorize Admin docs.
  const member = new Request("https://x.test/api/docs/openapi.json", {
    headers: { "x-essex-identity": "x", "x-essex-signature": "y" },
  });
  const memberRes = await docs.docsSpecResponse(member, env, spec, depsFor("ADMIN"));
  assert.equal(memberRes.status, 401);
  assert.ok(!(await memberRes.text()).includes(SPEC_MARKER));
  // EDITOR is a real catalogue grant: docs allow ADMIN or EDITOR.
  const editorRes = await docs.docsSpecResponse(
    assertionRequest({ grant: "EDITOR" }), env, spec, depsFor("EDITOR"));
  assert.equal(editorRes.status, 200);
  assert.ok((await editorRes.text()).includes(SPEC_MARKER));
  // Muse and studio-service assertions never open the docs either.
  const museRes = await docs.docsSpecResponse(
    assertionRequest({ actorKind: "MUSE" }), env, spec, depsFor("ADMIN"));
  assert.equal(museRes.status, 403);
  const serviceRes = await docs.docsSpecResponse(
    assertionRequest({ service: "studio" }), env, spec, depsFor("ADMIN"));
  assert.equal(serviceRes.status, 403);
  // Any service claim presence (even empty) is a service assertion.
  const emptyServiceRes = await docs.docsSpecResponse(
    assertionRequest({ service: "" }), env, spec, depsFor("ADMIN"));
  assert.equal(emptyServiceRes.status, 403);
});

test("api docs spec: Admin allowed 200, no-store", async () => {
  const res = await docs.docsSpecResponse(
    assertionRequest(), env, spec, depsFor("ADMIN"));
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const body = await res.json();
  assert.equal(body.openapi, "3.1.0");
  assert.ok(Object.keys(body.paths).length > 0);
});

test("api docs spec: authorize/nonce unavailable fails closed 503, no spec bytes", async () => {
  const down = {
    claimNonce: async () => true,
    authorize: async () => { throw new Error("studio down"); },
  };
  const res = await docs.docsSpecResponse(assertionRequest(), env, spec, down);
  assert.equal(res.status, 503);
  assert.ok(!(await res.text()).includes(SPEC_MARKER));
  const noNonce = { claimNonce: async () => { throw new Error("no db"); }, authorize: down.authorize };
  const res2 = await docs.docsSpecResponse(assertionRequest(), env, spec, noNonce);
  assert.equal(res2.status, 503);
  assert.ok(!(await res2.text()).includes(SPEC_MARKER));
  // Unconfigured secret with an assertion present is 503, never open.
  const res3 = await docs.docsSpecResponse(assertionRequest(), {}, spec, depsFor("ADMIN"));
  assert.equal(res3.status, 503);
});

test("api docs page gate: guest/member/editor blocked, Admin allowed, down 503", async () => {
  const guest = await docs.docsPageAuth(new Request("https://x.test/api/docs"), env, depsFor("ADMIN"));
  assert.deepEqual([guest.authorized, guest.status], [false, 401]);
  const editor = await docs.docsPageAuth(
    assertionRequest({ grant: "EDITOR" }, "https://x.test/api/docs"), env, depsFor("EDITOR"));
  assert.equal(editor.authorized, true);
  assert.equal(editor.actor.grant, "EDITOR");
  const admin = await docs.docsPageAuth(
    assertionRequest({}, "https://x.test/api/docs"), env, depsFor("ADMIN"));
  assert.equal(admin.authorized, true);
  assert.equal(admin.actor.grant, "ADMIN");
  const down = await docs.docsPageAuth(assertionRequest({}, "https://x.test/api/docs"), env, {
    claimNonce: async () => true,
    authorize: async () => { throw new Error("studio down"); },
  });
  assert.deepEqual([down.authorized, down.status], [false, 503]);
});

/* Anti-drift: every real API route must be documented, and every documented
 * operation must exist. Omissions need an allowlist entry with a reason. */
const OMISSIONS = [
  // { path: "/api/example", method: "get", reason: "internal only because ..." },
];
function routeFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...routeFiles(full));
    else if (/\.(ts|astro|js|mjs)$/.test(name)) out.push(full);
  }
  return out;
}
function realOperations() {
  const pagesDir = fileURLToPath(new URL("../../src/pages/", import.meta.url));
  const ops = new Map();
  for (const file of routeFiles(join(pagesDir, "api"))) {
    let route = "/" + relative(pagesDir, file).replace(/\\/g, "/");
    route = route.replace(/\.(ts|astro|js|mjs)$/, "").replace(/\/index$/, "");
    route = route.replace(/\[([^\]]+)\]/g, "{$1}");
    const source = readFileSync(file, "utf8");
    const methods = file.endsWith(".astro")
      ? ["get"]
      : [...source.matchAll(/^export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/gm)]
          .map((m) => m[1].toLowerCase());
    assert.ok(methods.length > 0, `no exported methods found in ${file}`);
    if (!ops.has(route)) ops.set(route, new Set());
    for (const method of methods) ops.get(route).add(method);
  }
  return ops;
}

test("api docs anti-drift: spec matches real routes exactly", () => {
  const real = realOperations();
  const omitted = new Set(OMISSIONS.map((o) => `${o.method} ${o.path}`));
  for (const entry of OMISSIONS)
    assert.ok(entry.reason && entry.reason.length > 10, "omission needs a reason");
  const problems = [];
  for (const [path, methods] of real)
    for (const method of methods) {
      if (omitted.has(`${method} ${path}`)) continue;
      if (!spec.paths[path]?.[method])
        problems.push(`undocumented route: ${method.toUpperCase()} ${path}`);
    }
  for (const [path, item] of Object.entries(spec.paths))
    for (const method of Object.keys(item))
      if (!real.get(path)?.has(method))
        problems.push(`documented but not implemented: ${method.toUpperCase()} ${path}`);
  assert.deepEqual(problems, []);
});

test("api docs spec: no secrets, proxy or credential examples", () => {
  const text = JSON.stringify(spec);
  for (const banned of ["proxy.scalar.com", "COLLECTIONS_ADMIN_ASSERTION_SECRET",
    "STUDIO_SERVICE_CREDENTIAL", "essex-archives", "r2Key", "presigned"])
    assert.ok(!text.includes(banned), `spec must not contain ${banned}`);
  assert.equal(spec.openapi, "3.1.0");
  for (const scheme of Object.values(spec.components.securitySchemes))
    assert.equal(scheme.type, "apiKey");
});

/* Docs sign-in: platform ticket -> exchange -> cookie gate, and the
 * 401 HTML redirect to the platform entry route. */
const PLATFORM_ENTRY = "https://essexfr-platform-preview.wudessex.workers.dev/admin/api-docs/collections";
function ticketToken(overrides = {}, secret = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    v: 1, aud: "collections-docs", sub: "11111111-1111-4111-8111-111111111111",
    role: "ADMIN", kind: "USER", exp: now + 120, nonce: "abcdef0123456789abcdef0123456789",
    ...overrides,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = b64url(createHmac("sha256", secret).update(payloadB64).digest());
  return payloadB64 + "." + sig;
}
const exchangeRequest = (token) => new Request("https://x.test/api/docs/exchange", {
  method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ token }),
});
const cookieOf = (res) => {
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "expected a Set-Cookie header");
  return setCookie.split(";")[0];
};

test("api docs: HTML guest 302 to platform entry (no spec), non-HTML guest JSON 401", async () => {
  const htmlRes = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json", { headers: { Accept: "text/html,application/xhtml+xml" } }),
    env, spec, depsFor("ADMIN"));
  assert.equal(htmlRes.status, 302);
  assert.equal(htmlRes.headers.get("location"), PLATFORM_ENTRY);
  assert.ok(!(await htmlRes.text()).includes(SPEC_MARKER));
  const jsonRes = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json", { headers: { Accept: "application/json" } }),
    env, spec, depsFor("ADMIN"));
  assert.equal(jsonRes.status, 401);
  assert.equal(jsonRes.headers.get("location"), null);
  const page = await docs.docsPageAuth(
    new Request("https://x.test/api/docs", { headers: { Accept: "text/html" } }), env, depsFor("ADMIN"));
  assert.deepEqual([page.authorized, page.status, page.redirect], [false, 401, PLATFORM_ENTRY]);
  const pageJson = await docs.docsPageAuth(new Request("https://x.test/api/docs"), env, depsFor("ADMIN"));
  assert.equal(pageJson.redirect, undefined);
});

test("api docs exchange: valid ADMIN ticket sets cookie, cookie passes gate, per-request authorize enforced", async () => {
  const res = await docs.docsExchangeResponse(exchangeRequest(ticketToken()), env, depsFor("ADMIN"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { redirect: "/api/docs" });
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie.includes("essexfr.docs=") && setCookie.includes("HttpOnly") &&
    setCookie.includes("Secure") && setCookie.includes("SameSite=Lax") && setCookie.includes("Path=/"));
  const cookie = cookieOf(res);
  const specRes = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json", { headers: { Cookie: cookie } }),
    env, spec, depsFor("ADMIN"));
  assert.equal(specRes.status, 200);
  assert.ok((await specRes.text()).includes(SPEC_MARKER));
  // The gate re-authorizes per request: grant gone => 403 even with cookie.
  const revoked = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json", { headers: { Cookie: cookie } }),
    env, spec, depsFor(null));
  assert.equal(revoked.status, 403);
});

test("api docs exchange: EDITOR allowed via ticket and via authorize result", async () => {
  const editorTicket = await docs.docsExchangeResponse(
    exchangeRequest(ticketToken({ role: "EDITOR" })), env, depsFor("EDITOR"));
  assert.equal(editorTicket.status, 200);
  const downgraded = await docs.docsExchangeResponse(
    exchangeRequest(ticketToken({ role: "ADMIN" })), env, depsFor("EDITOR"));
  assert.equal(downgraded.status, 200);
  const cookie = cookieOf(downgraded);
  const payload = JSON.parse(Buffer.from(cookie.split("=")[1].split(".")[0], "base64url").toString("utf8"));
  assert.equal(payload.role, "EDITOR");
  const specRes = await docs.docsSpecResponse(
    new Request("https://x.test/api/docs/openapi.json", { headers: { Cookie: cookie } }),
    env, spec, depsFor("EDITOR"));
  assert.equal(specRes.status, 200);
});

test("api docs exchange: wrong aud, expired and bad signature tickets 401 with no cookie", async () => {
  const now = Math.floor(Date.now() / 1000);
  for (const token of [
    ticketToken({ aud: "collections-admin-v1" }),
    ticketToken({ exp: now - 10 }),
    ticketToken({}, "a-different-test-secret-value"),
    "not-a-token",
  ]) {
    const res = await docs.docsExchangeResponse(exchangeRequest(token), env, depsFor("ADMIN"));
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("set-cookie"), null);
    assert.ok(!(await res.text()).includes(SPEC_MARKER));
  }
});

test("api docs exchange: MEMBER blocked 403, authorize unavailable 503, no cookie", async () => {
  const memberTicket = await docs.docsExchangeResponse(
    exchangeRequest(ticketToken({ role: "MEMBER" })), env, depsFor("ADMIN"));
  assert.equal(memberTicket.status, 403);
  assert.equal(memberTicket.headers.get("set-cookie"), null);
  const noGrant = await docs.docsExchangeResponse(
    exchangeRequest(ticketToken()), env, depsFor(null));
  assert.equal(noGrant.status, 403);
  assert.equal(noGrant.headers.get("set-cookie"), null);
  const down = await docs.docsExchangeResponse(exchangeRequest(ticketToken()), env, {
    authorize: async () => { throw new Error("studio down"); },
  });
  assert.equal(down.status, 503);
  assert.equal(down.headers.get("set-cookie"), null);
});

test("api docs exchange page: public HTML, no spec or Scalar bundle reference", async () => {
  const res = docs.docsExchangePageResponse();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-robots-tag"), "noindex");
  const body = await res.text();
  assert.ok(body.includes("/api/docs/exchange"));
  assert.ok(!body.includes("api-docs-spec") && !body.includes("@scalar") && !body.includes("openapi") && !body.includes("\"paths\""));
});
