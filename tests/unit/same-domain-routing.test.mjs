import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Same-domain namespace guards (openspec change
 * same-domain-collections-namespace): canonical redirects, the fail-closed
 * /collections blocklist, browser-source namespace purity, config/docs
 * contracts, and the strict CSP. Pure helpers live in src/lib/routing.ts.
 */
const R = await import("../../src/lib/routing.ts");
const root = fileURLToPath(new URL("../../", import.meta.url));
const pagesDir = join(root, "src/pages");

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/* ------------------------- canonical redirect helper ---------------------- */

test("redirect helper: exact /maps and /wills target with query preserved", () => {
  assert.equal(R.canonicalLocation("/maps", ""), "/maps/");
  assert.equal(R.canonicalLocation("/maps", "?x=1"), "/maps/?x=1");
  assert.equal(
    R.canonicalLocation("/wills", "?q=martha&will=abc"),
    "/wills/?q=martha&will=abc",
  );
});

test("redirect helper: non-matching paths are untouched (null)", () => {
  for (const path of [
    "/",
    "/maps/",
    "/wills/",
    "/mapsworthy",
    "/maps/foo",
    "/wills/foo",
    "/MAPS",
    "/wills2",
    "/collections/api/wills/search",
    "/api/wills/search",
  ]) {
    assert.equal(R.canonicalLocation(path, "?x=1"), null, path);
  }
});

/* --------------------------- namespace blocklist -------------------------- */

test("blocklist 404s the /collections admin/docs/health prefixes", () => {
  for (const path of [
    "/collections/api/admin",
    "/collections/api/admin/wills",
    "/collections/api/docs",
    "/collections/api/docs/openapi.json",
    "/collections/api/health",
    "/collections/admin",
    "/collections/admin/anything",
    "/collections/docs",
    "/collections/docs/x",
  ]) {
    assert.equal(R.isBlockedCollectionsPath(path), true, path);
  }
  for (const path of [
    "/maps",
    "/maps/",
    "/wills/",
    "/collections",
    "/collections/",
    "/collections/api/wills/search",
    "/collections/api/wills/5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001/pdf",
    "/collections/api/public/maps",
    "/collections/api/maps/abc/image",
    "/collections/favicon.svg",
    "/collections/_astro/maps.abc.css",
    "/api/health",
  ]) {
    assert.equal(R.isBlockedCollectionsPath(path), false, path);
  }
});

test("middleware wires the routing helpers (redirect/blocklist/headers)", () => {
  const mw = readFileSync(join(root, "src/middleware.ts"), "utf8");
  for (const fn of [
    "canonicalLocation",
    "canonicalScriptHashes",
    "isBlockedCollectionsPath",
    "securityHeaders",
  ])
    assert.ok(mw.includes(fn), `middleware must apply ${fn}`);
  assert.ok(mw.includes("isPrerendered"), "prerender guard must skip redirects");
  assert.ok(!mw.includes("Access-Control-Allow-Origin"), "no CORS in middleware");
});

test("filesystem proof: no admin/docs/health route files under src/pages/collections", () => {
  const nsDir = join(pagesDir, "collections");
  const files = walk(nsDir);
  assert.ok(files.length >= 10, `expected the ten namespace routes, saw ${files.length}`);
  for (const file of files) {
    const rel = relative(pagesDir, file).toLowerCase();
    assert.ok(
      !/(^|\/)(admin|docs|health)(\/|\.)/.test(rel),
      `forbidden route file in namespace: ${rel}`,
    );
  }
});

/* ------------------------- browser source purity -------------------------- */

function browserSources() {
  const out = walk(join(root, "src/scripts")).filter((f) => f.endsWith(".ts"));
  for (const name of ["maps.astro", "wills.astro", "index.astro"])
    out.push(join(pagesDir, name));
  out.push(join(root, "src/lib/wills/contracts.ts"));
  return out;
}

/** Positions of `needle` NOT immediately preceded by the `collections`
 * namespace (i.e. bare legacy references). `/collections/api/...`,
 * `/collections/_astro/...`, `/collections/favicon...` are allowed. */
function unnamespaced(text, needle) {
  const bad = [];
  let idx = 0;
  while ((idx = text.indexOf(needle, idx)) !== -1) {
    const before = text.slice(Math.max(0, idx - 12), idx);
    if (!before.endsWith("collections")) bad.push(idx);
    idx += needle.length;
  }
  return bad;
}

test("browser sources reference no bare /api/, /_astro or /favicon paths", () => {
  for (const file of browserSources()) {
    const text = readFileSync(file, "utf8");
    for (const needle of ["/api/", "/_astro", "/favicon"]) {
      const bad = unnamespaced(text, needle);
      assert.deepEqual(
        bad,
        [],
        `${relative(root, file)} has ${bad.length} un-namespaced ${needle} reference(s)`,
      );
    }
  }
});

/* ------------------------------ config / docs ----------------------------- */

test("astro.config sets the www site and namespaced assets", () => {
  const text = readFileSync(join(root, "astro.config.mjs"), "utf8");
  assert.ok(
    text.includes("https://www.essexfamilyresearch.org"),
    "site must be the www origin",
  );
  assert.ok(
    text.includes("'collections/_astro'") || text.includes('"collections/_astro"'),
    "build.assets must be collections/_astro",
  );
});

const SIX_ROUTES = [
  "www.essexfamilyresearch.org/maps",
  "www.essexfamilyresearch.org/maps/*",
  "www.essexfamilyresearch.org/wills",
  "www.essexfamilyresearch.org/wills/*",
  "www.essexfamilyresearch.org/collections",
  "www.essexfamilyresearch.org/collections/*",
];

test("docs carry the exact six routes and no www /maps* pattern", () => {
  const text = readFileSync(join(root, "docs/same-domain-routing.md"), "utf8");
  for (const route of SIX_ROUTES) {
    assert.ok(
      text.split("\n").includes(route),
      `docs must list the exact route line: ${route}`,
    );
  }
  assert.ok(
    !text.includes("www.essexfamilyresearch.org/maps*"),
    "the glued www wildcard pattern must never appear",
  );
  // The config only points at the doc — it must not activate routes itself.
  const cfg = readFileSync(join(root, "cloudflare.config.ts"), "utf8");
  for (const route of SIX_ROUTES) {
    const occurrences = cfg.split(route).length - 1;
    const commented = cfg
      .split("\n")
      .filter((line) => line.includes(route))
      .every((line) => line.trim().startsWith("//"));
    assert.ok(occurrences === 0 || commented, `route must be comment-only in config: ${route}`);
  }
});

/* ------------------------------- CSP / CORS -------------------------------- */

test("CSP allows the canonical inline Menubar behaviour by exact hash only", async () => {
  const hashes = await R.canonicalScriptHashes();
  assert.equal(hashes.length, 1);
  assert.match(hashes[0], /^'sha256-[A-Za-z0-9+/=]+'$/);
  const csp = R.contentSecurityPolicy(hashes);
  assert.ok(csp.includes(`script-src 'self' ${hashes[0]}`));
  assert.ok(!/script-src[^;]*unsafe-inline/.test(csp), "script-src never allows unsafe-inline");
  assert.ok(!csp.includes("unsafe-eval"));
  assert.ok(!csp.includes("*"));
  assert.equal(R.securityHeaders(hashes)["Content-Security-Policy"], csp);
  assert.equal(R.securityHeaders()["Content-Security-Policy"], R.CONTENT_SECURITY_POLICY);
});

test("CSP string: script-src 'self', no unsafe-eval, no wildcard", () => {
  const csp = R.CONTENT_SECURITY_POLICY;
  assert.ok(csp.includes("default-src 'self'"), "default-src 'self'");
  assert.ok(csp.includes("script-src 'self'"), "script-src 'self'");
  assert.ok(!csp.includes("unsafe-eval"), "no unsafe-eval");
  assert.ok(!csp.includes("*"), "no wildcard source");
  assert.ok(!csp.includes("'unsafe-eval'"), "no unsafe-eval (quoted)");
  const headers = R.securityHeaders();
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["Referrer-Policy"], "strict-origin-when-cross-origin");
  assert.ok(!("Access-Control-Allow-Origin" in headers), "securityHeaders never widen CORS");
});

test("no Access-Control-Allow-Origin anywhere in src", () => {
  for (const file of walk(join(root, "src"))) {
    const text = readFileSync(file, "utf8");
    assert.ok(
      !text.includes("Access-Control-Allow-Origin"),
      `CORS header in ${relative(root, file)}`,
    );
  }
});
