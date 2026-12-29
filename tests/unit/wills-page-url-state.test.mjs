import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Lane A task 2.3: shareable /wills URL state — parse, canonical serialize,
// malformed-param handling, and the catalogue-preserving detail transitions
// that browser Back/Escape rely on.
const U = await import("../../src/scripts/wills/url-state.ts");
const C = await import("../../src/lib/wills/contracts.ts");

const loadFixture = (name) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/wills/contracts/${name}`, import.meta.url), "utf8"),
  );

test("empty URL parses to contract defaults", () => {
  assert.deepEqual(U.parseUrlState(""), {
    q: "",
    parish: "",
    archive: "",
    century: "",
    sort: "surname-az",
    cursor: "",
    will: null,
    action: null,
  });
  assert.equal(U.serializeUrlState(U.parseUrlState("")), "");
});

test("nonempty query defaults to relevance sort", () => {
  assert.equal(U.parseUrlState("?q=martha").sort, "relevance");
  // …and relevance is never kept for an empty query.
  assert.equal(U.parseUrlState("?sort=relevance").sort, "surname-az");
  assert.equal(U.serializeUrlState(U.parseUrlState("?q=martha")), "?q=martha");
});

test("all catalogue params round-trip through serialize/parse", () => {
  const search =
    "?q=martha&parish=St+Margaret%27s&archive=Essex+Record+Office" +
    "&century=17&sort=year-asc&cursor=eyJyZXYiOjF9";
  const state = U.parseUrlState(search);
  assert.deepEqual(state, {
    q: "martha",
    parish: "St Margaret's",
    archive: "Essex Record Office",
    century: "17",
    sort: "year-asc",
    cursor: "eyJyZXYiOjF9",
    will: null,
    action: null,
  });
  assert.equal(U.serializeUrlState(state), search);
});

test("malformed sort falls back to the default, never reaches the API", () => {
  assert.equal(U.parseUrlState("?q=x&sort=bogus").sort, "relevance");
  assert.equal(U.parseUrlState("?sort=DROP+TABLE").sort, "surname-az");
  assert.ok(!U.serializeUrlState(U.parseUrlState("?q=x&sort=bogus")).includes("sort="));
});

test("overlong q is clamped to the 120-char contract cap", () => {
  const long = "x".repeat(200);
  const state = U.parseUrlState(`?q=${long}`);
  assert.equal(state.q.length, C.QUERY_MAX_CHARS);
  assert.equal(C.QUERY_MAX_CHARS, 120);
});

test("malformed century values are dropped; unknown and valid kept", () => {
  assert.equal(U.parseUrlState("?century=17").century, "17");
  assert.equal(U.parseUrlState("?century=07").century, "7");
  assert.equal(U.parseUrlState(`?century=${C.CENTURY_UNKNOWN}`).century, "unknown");
  for (const bad of ["100", "0", "abc", "-5", "17.5", ""]) {
    assert.equal(U.parseUrlState(`?century=${bad}`).century, "", `should drop ${bad}`);
  }
});

test("invalid cursor is dropped; opaque base64url cursor kept", () => {
  assert.equal(U.parseUrlState("?cursor=eyJyZXYiOjF9").cursor, "eyJyZXYiOjF9");
  for (const bad of ["abc/def", "a b", "a=b", "x".repeat(3000)]) {
    assert.equal(U.parseUrlState(`?cursor=${encodeURIComponent(bad)}`).cursor, "");
  }
});

test("action requires a valid will and a view|download value", () => {
  assert.equal(U.parseUrlState("?action=view").action, null, "action without will dropped");
  assert.equal(U.parseUrlState("?will=abc-123&action=bogus").action, null);
  assert.equal(U.parseUrlState("?will=abc-123&action=download").action, "download");
  assert.equal(U.parseUrlState("?will=%20%20&action=view").will, null, "invalid will dropped");
  assert.equal(U.parseUrlState("?will=abc-123&action=view").will, "abc-123");
});

test("sign-in-return fixture deep links parse to their expected states", () => {
  const fx = loadFixture("sign-in-return.json");
  const [, first, third] = fx.allowed;

  const a = U.parseUrlState(first.slice(first.indexOf("?")));
  assert.equal(a.will, "5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001");
  assert.equal(a.action, "view");
  assert.equal(a.sort, "surname-az");
  assert.equal(U.serializeUrlState(a), first.slice(first.indexOf("?")));

  const b = U.parseUrlState(third.slice(third.indexOf("?")));
  assert.equal(b.q, "martha");
  assert.equal(b.parish, "St Margaret's");
  assert.equal(b.sort, "surname-az");
  assert.equal(b.action, "download");
  assert.equal(U.serializeUrlState(b), third.slice(third.indexOf("?")));
});

test("closing detail keeps the catalogue state (Back/Escape invariant)", () => {
  const deepLink = "/wills?q=martha&parish=St+Margaret%27s&sort=surname-az" +
    "&will=5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001&action=download";
  const open = U.parseUrlState(deepLink.slice(deepLink.indexOf("?")));
  const closed = U.serializeUrlState({ ...open, will: null, action: null });
  assert.equal(closed, "?q=martha&parish=St+Margaret%27s&sort=surname-az");
  assert.ok(!closed.includes("will="));
  assert.ok(!closed.includes("action="));
  // …and opening a detail from a catalogue state only appends the will.
  const reopened = U.serializeUrlState({ ...U.parseUrlState(closed), will: "abc-123" });
  assert.ok(reopened.startsWith("?q=martha"));
  assert.ok(reopened.includes("will=abc-123"));
});

test("catalogueEquals compares only query/filter/sort/page fields", () => {
  const base = U.parseUrlState("?q=x&sort=relevance");
  assert.ok(U.catalogueEquals(base, U.parseUrlState("?q=x&sort=relevance&will=abc")));
  assert.ok(!U.catalogueEquals(base, U.parseUrlState("?q=y&sort=relevance")));
  assert.ok(!U.catalogueEquals(base, U.parseUrlState("?q=x&sort=year-asc")));
  assert.ok(!U.catalogueEquals(base, U.parseUrlState("?q=x&sort=relevance&cursor=abc")));
});

test("hasActiveFilters drives the Clear filters affordance", () => {
  assert.equal(U.hasActiveFilters(U.parseUrlState("")), false);
  for (const search of ["?q=a", "?parish=X", "?archive=Y", "?century=17"]) {
    assert.equal(U.hasActiveFilters(U.parseUrlState(search)), true, search);
  }
  // sort alone is a preference, not a filter
  assert.equal(U.hasActiveFilters(U.parseUrlState("?sort=year-asc")), false);
});
