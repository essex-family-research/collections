import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Task 1.2 verification: frozen public contracts + contract fixtures.
const C = await import("../../src/lib/wills/contracts.ts");

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}`, import.meta.url), "utf8"),
  );

const PUBLIC_WILL_KEYS = [
  "archive", "century", "county", "firstName", "hasPdf", "id",
  "occupation", "parish", "reference", "surname", "year",
];

test("bounded search limits match design.md", () => {
  assert.equal(C.SEARCH_DEFAULT_LIMIT, 24);
  assert.equal(C.SEARCH_MAX_LIMIT, 48);
  assert.equal(C.QUERY_MAX_CHARS, 120);
  assert.deepEqual([...C.SORT_KEYS], [
    "relevance", "surname-az", "surname-za", "year-asc", "year-desc",
  ]);
  assert.ok(C.SEARCH_CACHE_SECONDS <= 60);
  assert.ok(C.FACETS_CACHE_SECONDS <= 300);
});

test("default sort: relevance with query, surname otherwise", () => {
  assert.equal(C.defaultSort("martha"), "relevance");
  assert.equal(C.defaultSort("  "), "surname-az");
  assert.equal(C.defaultSort(""), "surname-az");
});

test("century rule: (year-1)/100+1 for positive years, else null", () => {
  assert.equal(C.centuryOf(1603), 17);
  assert.equal(C.centuryOf(1700), 17);
  assert.equal(C.centuryOf(1701), 18);
  assert.equal(C.centuryOf(1), 1);
  assert.equal(C.centuryOf(null), null);
  assert.equal(C.centuryOf(0), null);
  assert.equal(C.centuryOf(-50), null);
  assert.equal(C.centuryOf(12.5), null);
});

test("error envelope mapping covers 400/429/503", () => {
  assert.deepEqual(C.ERROR_STATUS, {
    invalid_request: 400,
    rate_limited: 429,
    service_unavailable: 503,
  });
});

test("safe return path accepts only same-origin /wills paths", () => {
  const fx = loadFixture("sign-in-return.json");
  for (const allowed of fx.allowed) {
    assert.equal(C.safeReturnPath(allowed), allowed, `should accept ${allowed}`);
  }
  for (const rejected of fx.rejected) {
    assert.equal(C.safeReturnPath(rejected), null, `should reject ${rejected}`);
  }
  assert.equal(C.safeReturnPath(undefined), null);
});

test("signInUrl keeps safe path, falls back to /wills", () => {
  assert.equal(
    C.signInUrl("/wills?will=abc&action=view"),
    "/sign-in?returnTo=%2Fwills%3Fwill%3Dabc%26action%3Dview",
  );
  assert.equal(C.signInUrl("https://evil.example"), "/sign-in?returnTo=%2Fwills");
});

test("pdf endpoint URL is same-origin with download flag", () => {
  assert.equal(C.pdfEndpointUrl("abc-123", false), "/collections/api/wills/abc-123/pdf?download=0");
  assert.equal(C.pdfEndpointUrl("abc-123", true), "/collections/api/wills/abc-123/pdf?download=1");
  assert.equal(C.pdfEndpointUrl("../../etc/passwd", false),
    "/collections/api/wills/..%2F..%2Fetc%2Fpasswd/pdf?download=0");
});

test("search-default fixture exposes approved public fields only", () => {
  const fx = loadFixture("search-default.json");
  assert.equal(fx.response.status, 200);
  const { items, nextCursor, total } = fx.response.body;
  assert.ok(Array.isArray(items) && items.length > 0);
  assert.equal(typeof nextCursor, "string");
  assert.equal(typeof total, "number");
  for (const item of items) {
    assert.deepEqual(Object.keys(item).sort(), PUBLIC_WILL_KEYS,
      `unexpected keys in item: ${Object.keys(item)}`);
    assert.equal(typeof item.hasPdf, "boolean");
  }
  const maxAge = Number(/max-age=(\d+)/.exec(fx.response.headers["Cache-Control"])[1]);
  assert.ok(maxAge <= 60, `search cache ${maxAge}s exceeds 60s`);
});

test("error fixtures use the documented envelope", () => {
  for (const [name, status] of [
    ["search-invalid.json", 400],
    ["search-rate-limited.json", 429],
    ["search-unavailable.json", 503],
  ]) {
    const fx = loadFixture(name);
    assert.equal(fx.response.status, status, name);
    const { error } = fx.response.body;
    assert.equal(typeof error.code, "string");
    assert.equal(typeof error.message, "string");
    assert.equal(C.ERROR_STATUS[error.code], status, `${name}: code/status mismatch`);
    const text = JSON.stringify(fx.response.body);
    assert.ok(!/r2|storage|sql|select |stack/i.test(text), `${name} leaks internals`);
  }
});

test("facets fixture includes unknown-century bucket within TTL", () => {
  const fx = loadFixture("facets.json");
  const body = fx.response.body;
  for (const key of ["parish", "archive", "century"]) {
    assert.ok(Array.isArray(body[key]) && body[key].length > 0, key);
    for (const bucket of body[key]) {
      assert.equal(typeof bucket.value, "string");
      assert.equal(typeof bucket.count, "number");
    }
  }
  assert.ok(body.century.some((b) => b.value === C.CENTURY_UNKNOWN));
  const maxAge = Number(/max-age=(\d+)/.exec(fx.response.headers["Cache-Control"])[1]);
  assert.ok(maxAge <= 300, `facets cache ${maxAge}s exceeds 300s`);
});

test("pdf contract fixture matches frozen platform expectations", () => {
  const fx = loadFixture("pdf-contract.json");
  assert.deepEqual(fx.methods, ["GET", "HEAD"]);
  for (const code of ["401", "403", "404", "416", "503"]) {
    assert.ok(fx.statusCodes[code], `missing status ${code}`);
  }
  assert.equal(fx.headers["Cache-Control"], "private, no-store");
  assert.equal(fx.headers["X-Content-Type-Options"], "nosniff");
  assert.ok(fx.ranges.rejected.includes("multi-range"));
});
