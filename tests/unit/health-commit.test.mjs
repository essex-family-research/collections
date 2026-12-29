import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveCommit } from "../../src/lib/commit.mjs";

// Fail-closed contract for the /api/health commit field: only a hex SHA
// (7-40 chars, normalized lowercase) is ever reported; everything else
// ("main", "", undefined, non-hex, wrong length) must resolve to "unknown"
// so production verification can never match a branch name.

test("accepts a full 40-character SHA", () => {
  const sha = "2db939cf6dc05297740076860357b1ca6a106f6a";
  assert.equal(resolveCommit(sha), sha);
});

test("accepts short SHAs of 7+ hex characters", () => {
  assert.equal(resolveCommit("abc1234"), "abc1234");
  assert.equal(resolveCommit("abc1234d"), "abc1234d");
  assert.equal(resolveCommit("a".repeat(39)), "a".repeat(39));
});

test("normalizes uppercase hex to lowercase", () => {
  assert.equal(
    resolveCommit("2DB939CF6DC05297740076860357B1CA6A106F6A"),
    "2db939cf6dc05297740076860357b1ca6a106f6a",
  );
  assert.equal(resolveCommit("AbCdEf1"), "abcdef1");
});

test("trims surrounding whitespace, then validates", () => {
  const sha = "2db939cf6dc05297740076860357b1ca6a106f6a";
  assert.equal(resolveCommit(`  ${sha}\n`), sha);
  assert.equal(resolveCommit("\tdeadbeef "), "deadbeef");
});

test("whitespace-only and internal-whitespace values are rejected", () => {
  assert.equal(resolveCommit(""), "unknown");
  assert.equal(resolveCommit("   "), "unknown");
  assert.equal(resolveCommit(" \n\t "), "unknown");
  assert.equal(resolveCommit("abc 1234"), "unknown");
  assert.equal(resolveCommit("dead beef"), "unknown");
});

test("branch name 'main' resolves to unknown, never literal 'main'", () => {
  assert.equal(resolveCommit("main"), "unknown");
  assert.equal(resolveCommit("MAIN"), "unknown");
  assert.equal(resolveCommit("main\n"), "unknown");
  assert.equal(resolveCommit("master"), "unknown");
});

test("undefined, null, and non-string inputs resolve to unknown", () => {
  assert.equal(resolveCommit(undefined), "unknown");
  assert.equal(resolveCommit(null), "unknown");
  assert.equal(resolveCommit(12345678), "unknown");
  assert.equal(resolveCommit({}), "unknown");
  assert.equal(resolveCommit(["abc1234"]), "unknown");
});

test("non-hex text resolves to unknown", () => {
  assert.equal(resolveCommit("not-a-sha"), "unknown");
  assert.equal(resolveCommit("0xabc1234"), "unknown");
  assert.equal(resolveCommit("g123456"), "unknown");
  assert.equal(resolveCommit("sha256:abc"), "unknown");
});

test("hex strings shorter than 7 characters resolve to unknown", () => {
  assert.equal(resolveCommit("abc123"), "unknown");
  assert.equal(resolveCommit("abc"), "unknown");
});

test("hex strings of 41+ characters resolve to unknown", () => {
  assert.equal(resolveCommit("a".repeat(41)), "unknown");
  assert.equal(resolveCommit("2db939cf6dc05297740076860357b1ca6a106f6ab"), "unknown");
  assert.equal(resolveCommit("f".repeat(100)), "unknown");
});
