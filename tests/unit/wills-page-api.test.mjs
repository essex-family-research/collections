import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Lane A task 2.2/2.4: the fetch wrapper behind the page, exercised with the
// frozen contract fixtures (mock fetch — no live Lane B API required).
const api = await import("../../src/scripts/wills/api.ts");
const C = await import("../../src/lib/wills/contracts.ts");

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}`, import.meta.url), "utf8"),
  );

const jsonFetch = (body, status = 200, headers = {}) => {
  const capture = { url: null };
  const impl = async (url) => {
    capture.url = url;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  };
  impl.capture = capture;
  return impl;
};

/* ------------------------------ buildSearchQuery -------------------------- */

test("buildSearchQuery omits empty params and applies contract defaults", () => {
  const params = api.buildSearchQuery({});
  assert.equal(params.get("sort"), "surname-az");
  assert.equal(params.get("limit"), String(C.SEARCH_DEFAULT_LIMIT));
  assert.equal(params.get("q"), null);
  assert.equal(params.get("cursor"), null);
  assert.equal(params.get("parish"), null);
});

test("buildSearchQuery trims q, defaults relevance, caps length", () => {
  const withQuery = api.buildSearchQuery({ q: "  Martha  " });
  assert.equal(withQuery.get("q"), "Martha");
  assert.equal(withQuery.get("sort"), "relevance");

  const overlong = api.buildSearchQuery({ q: "x".repeat(300) });
  assert.equal(overlong.get("q").length, C.QUERY_MAX_CHARS);
  // Never send an over-cap q that Lane B would 400.
  assert.ok(overlong.get("q").length <= 120);
});

test("buildSearchQuery clamps limit to the 24/48 window", () => {
  assert.equal(api.buildSearchQuery({ limit: 99 }).get("limit"), String(C.SEARCH_MAX_LIMIT));
  assert.equal(api.buildSearchQuery({ limit: 0 }).get("limit"), String(C.SEARCH_DEFAULT_LIMIT));
  assert.equal(api.buildSearchQuery({ limit: 30 }).get("limit"), "30");
  assert.equal(api.buildSearchQuery({ limit: NaN }).get("limit"), String(C.SEARCH_DEFAULT_LIMIT));
});

test("buildSearchQuery keeps only valid filters, sorts, cursors", () => {
  assert.equal(api.buildSearchQuery({ century: "17" }).get("century"), "17");
  assert.equal(api.buildSearchQuery({ century: "unknown" }).get("century"), "unknown");
  assert.equal(api.buildSearchQuery({ century: "100" }).get("century"), null);
  assert.equal(api.buildSearchQuery({ century: "abc" }).get("century"), null);
  assert.equal(api.buildSearchQuery({ cursor: "eyJyZXYiOjF9" }).get("cursor"), "eyJyZXYiOjF9");
  assert.equal(api.buildSearchQuery({ cursor: "a b" }).get("cursor"), null);
  assert.equal(
    api.buildSearchQuery({ parish: " St Margaret's " }).get("parish"),
    "St Margaret's",
  );
  // An unknown sort never ships; the default for the current query is used.
  assert.equal(api.buildSearchQuery({ sort: "bogus" }).get("sort"), "surname-az");
  assert.equal(api.buildSearchQuery({ q: "a", sort: "bogus" }).get("sort"), "relevance");
});

test("isCenturyValue matches the contract century filter", () => {
  assert.equal(api.isCenturyValue("17"), true);
  assert.equal(api.isCenturyValue("99"), true);
  assert.equal(api.isCenturyValue(C.CENTURY_UNKNOWN), true);
  assert.equal(api.isCenturyValue("0"), false);
  assert.equal(api.isCenturyValue("100"), false);
});

/* -------------------------------- searchWills ------------------------------ */

test("searchWills parses the search-default contract fixture", async () => {
  const fx = loadFixture("search-default.json");
  const fetchImpl = jsonFetch(fx.response.body, fx.response.status, fx.response.headers);

  const result = await api.searchWills({}, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.data.total, 137);
  assert.equal(result.data.nextCursor, "eyJyZXYiOjF9");
  assert.equal(result.data.items.length, fx.response.body.items.length);

  const requested = new URL(fetchImpl.capture.url, "https://example.test");
  assert.equal(requested.pathname, "/collections/api/wills/search");
  assert.equal(requested.searchParams.get("limit"), String(C.SEARCH_DEFAULT_LIMIT));
  assert.equal(requested.searchParams.get("sort"), "surname-az");
  assert.equal(requested.searchParams.get("q"), null);

  // Every item exposes only the approved public keys.
  const expectedKeys = [
    "archive", "century", "county", "firstName", "hasPdf", "id",
    "occupation", "parish", "reference", "surname", "year",
  ].sort();
  for (const item of result.data.items) {
    assert.deepEqual(Object.keys(item).sort(), expectedKeys);
  }
});

test("searchWills forwards q/filters/sort/cursor to the endpoint", async () => {
  const fx = loadFixture("search-default.json");
  const fetchImpl = jsonFetch(fx.response.body);
  await api.searchWills(
    { q: "Aylett", parish: "Fyfield", century: "17", sort: "year-desc", cursor: "abcDEF-123" },
    fetchImpl,
  );
  const requested = new URL(fetchImpl.capture.url, "https://example.test");
  assert.equal(requested.searchParams.get("q"), "Aylett");
  assert.equal(requested.searchParams.get("parish"), "Fyfield");
  assert.equal(requested.searchParams.get("century"), "17");
  assert.equal(requested.searchParams.get("sort"), "year-desc");
  assert.equal(requested.searchParams.get("cursor"), "abcDEF-123");
});

test("lookupWill requests an exact published ID without search parameters", async () => {
  const fx = loadFixture("search-by-id.json");
  const fetchImpl = jsonFetch(fx.response.body);
  const id = fx.request.query.id;
  const result = await api.lookupWill(id, fetchImpl);
  assert.equal(result.ok, true);
  assert.equal(result.data.items[0].id, id);
  const requested = new URL(fetchImpl.capture.url, "https://example.test");
  assert.equal(requested.pathname, C.SEARCH_ENDPOINT);
  assert.deepEqual([...requested.searchParams.entries()], [[C.SEARCH_ID_PARAM, id]]);
});

test("lookupWill rejects invalid IDs before a request", async () => {
  let called = false;
  const result = await api.lookupWill("../private", async () => {
    called = true;
    throw new Error("unexpected request");
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.status, 400);
  assert.equal(called, false);
});

/* ------------------------- 400 / 429 / 503 mapping ------------------------- */

test("400 maps to invalid_request with the envelope message", async () => {
  const fx = loadFixture("search-invalid.json");
  const fetchImpl = jsonFetch(fx.response.body, 400, fx.response.headers);
  const result = await api.searchWills({ q: "x" }, fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.error.status, 400);
  assert.equal(result.error.code, "invalid_request");
  assert.equal(result.error.message, fx.response.body.error.message);
  assert.equal(result.error.retryAfter, null);
});

test("429 maps to rate_limited and surfaces Retry-After", async () => {
  const fx = loadFixture("search-rate-limited.json");
  const fetchImpl = jsonFetch(fx.response.body, 429, fx.response.headers);
  const result = await api.searchWills({}, fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.error.status, 429);
  assert.equal(result.error.code, "rate_limited");
  assert.equal(result.error.retryAfter, 60);
});

test("503 maps to service_unavailable with the envelope message", async () => {
  const fx = loadFixture("search-unavailable.json");
  const fetchImpl = jsonFetch(fx.response.body, 503, fx.response.headers);
  const result = await api.searchWills({}, fetchImpl);
  assert.equal(result.ok, false);
  assert.equal(result.error.status, 503);
  assert.equal(result.error.code, "service_unavailable");
  assert.equal(result.error.message, fx.response.body.error.message);
});

test("network failure degrades to a retryable unavailable error", async () => {
  const result = await api.searchWills({}, async () => {
    throw new TypeError("fetch failed");
  });
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "service_unavailable");
  assert.equal(result.error.retryAfter, null);
});

test("caller aborts propagate as AbortError (no stale-result race)", async () => {
  const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
  await assert.rejects(
    api.searchWills({}, async () => Promise.reject(abortError)),
    (error) => error.name === "AbortError",
  );
});

test("non-JSON and malformed 200 bodies are rejected, not rendered", async () => {
  const notJson = await api.searchWills({}, async () => new Response("<html>", { status: 200 }));
  assert.equal(notJson.ok, false);
  assert.equal(notJson.error.code, "service_unavailable");

  const wrongShape = await api.searchWills(
    {},
    async () => new Response(JSON.stringify({ items: "nope" }), { status: 200 }),
  );
  assert.equal(wrongShape.ok, false);
  assert.equal(wrongShape.error.code, "service_unavailable");
});

/* --------------------------------- facets --------------------------------- */

test("fetchFacets parses the facets fixture incl. unknown century", async () => {
  const fx = loadFixture("facets.json");
  const fetchImpl = jsonFetch(fx.response.body, 200, fx.response.headers);
  const result = await api.fetchFacets(fetchImpl);
  assert.equal(result.ok, true);
  assert.ok(result.data.parish.length > 0);
  assert.ok(result.data.archive.length > 0);
  assert.ok(result.data.century.some((bucket) => bucket.value === C.CENTURY_UNKNOWN));
  const requested = new URL(fetchImpl.capture.url, "https://example.test");
  assert.equal(requested.pathname, "/collections/api/wills/facets");
});
