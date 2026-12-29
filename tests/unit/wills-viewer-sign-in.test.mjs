import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Task 4.2: safe `/wills` sign-in return preserving query/filter/sort/Will/action,
// verified against the frozen allowlist/rejection fixture.
const S = await import("../../src/scripts/viewer/sign-in.ts");
const C = await import("../../src/lib/wills/contracts.ts");

const fixture = JSON.parse(
  readFileSync(new URL("../fixtures/wills/contracts/sign-in-return.json", import.meta.url), "utf8"),
);
const WILL = "5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001";

test("return path preserves query, filter, sort, Will and action", () => {
  // Entry already carrying will/action with the same values is reproduced exactly.
  assert.equal(
    S.buildWillReturnPath(fixture.allowed[1], WILL, "view"),
    "/wills?will=5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001&action=view",
  );
  assert.equal(S.buildWillReturnPath(fixture.allowed[0], WILL, "view"), `/wills?will=${WILL}&action=view`);

  // Full catalogue state entry: exact reproduction (allowlist order).
  assert.equal(
    S.buildWillReturnPath(fixture.allowed[2], WILL, "download"),
    "/wills?q=martha&parish=St+Margaret%27s&sort=surname-az&will=5f2b1c8e-9d47-4a6b-8c31-2e7a90b5d001&action=download",
  );

  // Every produced path must pass the frozen contract gate itself.
  for (const action of ["view", "download"]) {
    for (const target of [fixture.allowed[0], fixture.allowed[1], fixture.allowed[2]]) {
      const built = S.buildWillReturnPath(target, WILL, action);
      assert.ok(built !== null, `expected a path for ${target}`);
      assert.equal(C.safeReturnPath(built), built);
    }
  }
});

test("all allowlisted fixture targets survive with decoded state intact", () => {
  for (const target of fixture.allowed) {
    const built = S.buildWillReturnPath(target, WILL, "view");
    assert.ok(built !== null, `should accept ${target}`);
    const parsed = new URL(built, "http://localhost");
    assert.equal(parsed.origin, "http://localhost");
    assert.equal(parsed.pathname, "/wills");
    assert.equal(parsed.searchParams.get("will"), WILL);
    assert.equal(parsed.searchParams.get("action"), "view");
    const source = new URL(target, "http://localhost");
    for (const key of ["q", "parish", "archive", "century", "sort", "cursor"]) {
      if (source.searchParams.has(key)) {
        assert.equal(parsed.searchParams.get(key), source.searchParams.get(key), `${key} in ${target}`);
      }
    }
  }
});

test("external and unsupported return targets are rejected (fixture rejected list)", () => {
  assert.ok(fixture.rejected.length > 0);
  for (const rejected of fixture.rejected) {
    assert.equal(
      S.buildWillReturnPath(rejected, WILL, "view"),
      null,
      `should reject ${JSON.stringify(rejected)}`,
    );
    // Rejection falls back to the Wills landing page, never an external origin.
    assert.equal(
      S.willSignInUrl(rejected, WILL, "view"),
      "/sign-in?returnTo=%2Fwills",
      `fallback mismatch for ${JSON.stringify(rejected)}`,
    );
    assert.equal(S.willSignInUrl(rejected, WILL, "view"), fixture.fallbackWhenRejected && C.signInUrl("/wills"));
  }
});

test("buildWillReturnPath validates willId and action", () => {
  assert.equal(S.buildWillReturnPath("/wills", "", "view"), null);
  assert.equal(S.buildWillReturnPath("/wills", WILL, "print"), null);
  assert.equal(S.buildWillReturnPath("", WILL, "view"), null);
  assert.equal(S.buildWillReturnPath(undefined, WILL, "view"), null);
});

test("fragments are dropped and empty values normalized", () => {
  assert.equal(
    S.buildWillReturnPath("/wills?q=martha#results", WILL, "view"),
    `/wills?q=martha&will=${WILL}&action=view`,
  );
  assert.equal(S.buildWillReturnPath("/wills?q=", WILL, "view"), `/wills?will=${WILL}&action=view`);
  assert.equal(
    S.buildWillReturnPath("/wills?cursor=opaque-cursor", WILL, "download"),
    `/wills?cursor=opaque-cursor&will=${WILL}&action=download`,
  );
});

test("Astro trailing slash route keeps the Will return state", () => {
  assert.equal(
    S.buildWillReturnPath("/wills/?q=martha", WILL, "view"),
    `/wills?q=martha&will=${WILL}&action=view`,
  );
});

test("the sign-in URL itself stays on the allowlisted sign-in route", () => {
  const url = new URL(S.willSignInUrl(fixture.allowed[1], WILL, "download"), "http://localhost");
  assert.equal(url.pathname, C.SIGN_IN_PATH);
  assert.equal(url.searchParams.get(C.SIGN_IN_RETURN_PARAM), fixture.allowed[1].replace("action=view", `action=download`));
});
