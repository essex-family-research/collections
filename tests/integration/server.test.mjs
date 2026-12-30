import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Integration tests: boot the real production preview server (built output,
 * no mocks) and exercise HTTP behavior end to end. Non-destructive: only
 * reads. Requires a prior `npm run build` (CI reuses the build job artifacts).
 */

const repoRoot = path.resolve(
  fileURLToPath(new URL("../../", import.meta.url)),
);
const BASE = "http://localhost:44321";

let server = null;
let serverLog = "";

async function waitForHealth(timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.status === 200) return true;
      lastError = new Error(`status ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(
    `preview server did not become healthy within ${timeoutMs}ms: ${lastError}; log tail: ${serverLog.slice(-2000)}`,
  );
}

before(
  async () => {
    server = spawn(
      "npm",
      ["run", "preview", "--", "--ignore-lock", "--port", "44321"],
      {
        cwd: repoRoot,
        env: { ...process.env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      },
    );
    server.stdout.on("data", (chunk) => {
      serverLog += String(chunk);
    });
    server.stderr.on("data", (chunk) => {
      serverLog += String(chunk);
    });
    await waitForHealth();
  },
  { timeout: 90_000 },
);

after(() => {
  if (server && server.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      try {
        server.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
  }
});

test("GET /api/health returns identity and deployment fields", async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.equal(body.service, "collections");
  assert.equal(typeof body.version, "string");
  assert.ok(body.version.length > 0, "version must be non-empty");
  assert.match(body.commit, /^([0-9a-f]{7,40}|unknown)$/);
  assert.equal(typeof body.timestamp, "string");
  assert.ok(
    !Number.isNaN(Date.parse(body.timestamp)),
    "timestamp must be parseable",
  );
});

test("GET /api/health is never cached", async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("GET / serves the home page as HTML", async () => {
  const res = await fetch(`${BASE}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/html/);
  const html = await res.text();
  assert.match(html, /<html/i);
  assert.match(html, /<\/html>/i);
});

test("Wills APIs block guests 401 before any DB lookup (flag on)", async () => {
  // Catalogue flag enabled by Michael 2026-12-30 (cloudflare.config.ts
  // "true"): an unsigned guest request must be rejected 401 before input
  // parsing or any database lookup, never served catalogue data.
  for (const route of ["/api/wills/search", "/api/wills/facets"]) {
    const res = await fetch(`${BASE}${route}`);
    assert.equal(res.status, 401, `${route} must block guests before the DB`);
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.deepEqual(await res.json(), {
      error: {
        code: "unauthorized",
        message: "Member sign-in is required.",
      },
    });
  }
});

test("unknown routes do not leak server internals", async () => {
  const res = await fetch(`${BASE}/api/does-not-exist`);
  assert.ok(
    res.status === 404 || res.status === 200,
    `unexpected status ${res.status}`,
  );
  const text = await res.text();
  assert.ok(
    !text.includes("node_modules"),
    "response must not expose filesystem paths",
  );
});
