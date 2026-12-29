import { test } from "node:test";
import assert from "node:assert/strict";
import {
  classifyRootCause,
  redact,
  tail,
} from "../../scripts/ci/collect-failure.mjs";

test("network errors classify as infrastructure", () => {
  const result = classifyRootCause("fetch failed: ECONNREFUSED 127.0.0.1:443");
  assert.equal(result.cause, "infrastructure");
  assert.equal(result.needsManualTriage, false);
});

test("assertion failures classify as test", () => {
  const result = classifyRootCause(
    "AssertionError: expected 200 to equal 500\n  at test",
  );
  assert.equal(result.cause, "test");
});

test("type errors classify as code", () => {
  const result = classifyRootCause(
    "TypeError: Cannot read properties of undefined",
  );
  assert.equal(result.cause, "code");
});

test("typescript diagnostics classify as code", () => {
  const result = classifyRootCause(
    "src/x.ts(3,1): error TS2322: Type string is not assignable",
  );
  assert.equal(result.cause, "code");
});

test("quality-gate policy messages classify as policy (never paper over)", () => {
  const result = classifyRootCause("policy-integrity: drift: scripts/ci/x.mjs");
  assert.equal(result.cause, "policy");
});

test('infrastructure outranks code when both appear (do not "fix" flakes)', () => {
  const result = classifyRootCause(
    "Error: socket hang up\nTypeError: undefined is not a function",
  );
  assert.equal(result.cause, "infrastructure");
});

test("unknown logs are flagged for manual triage", () => {
  const result = classifyRootCause("something unusual happened");
  assert.equal(result.cause, "unknown");
  assert.equal(result.needsManualTriage, true);
});

test("empty input is unknown, not a guess", () => {
  assert.equal(classifyRootCause("").cause, "unknown");
  assert.equal(classifyRootCause(null).cause, "unknown");
});

test("redact removes secret-shaped lines from logs", () => {
  const fakeToken = ["ghp", "abcdefghij1234567890abcdef123456"].join("_");
  const noisy = ["normal line", `export TOKEN=${fakeToken}`, "end"].join("\n");
  const cleaned = redact(noisy);
  assert.ok(!cleaned.includes("ghp_"));
  assert.match(cleaned, /redacted/);
  assert.ok(cleaned.includes("normal line"));
});

test("tail bounds log size", () => {
  const long = "x".repeat(10_000);
  const bounded = tail(long, 100);
  assert.ok(bounded.length < 200);
  assert.match(bounded, /truncated/);
  assert.equal(tail("short", 100), "short");
});
