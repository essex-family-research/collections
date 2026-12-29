import { test } from "node:test";
import assert from "node:assert/strict";

// Task 4.3: distinct states for 401/403/404/503 + session expiry on later range
// requests, using PDF_STATUS codes, with copy that never leaks private details.
const ST = await import("../../src/scripts/viewer/status.ts");
const M = await import("../../src/scripts/viewer/messages.ts");
const C = await import("../../src/lib/wills/contracts.ts");

const KINDS = ["sign-in", "session-expired", "forbidden", "missing", "unavailable"];

test("401: initial request opens sign-in, later request is session expiry", () => {
  const initial = ST.classifyPdfFailure(C.PDF_STATUS.unauthorized, "initial");
  assert.equal(initial.kind, "sign-in");
  assert.equal(initial.signIn, true);
  assert.equal(initial.retryable, false);
  assert.equal(initial.status, 401);

  const later = ST.classifyPdfFailure(C.PDF_STATUS.unauthorized, "later");
  assert.equal(later.kind, "session-expired");
  assert.equal(later.signIn, true);
  assert.equal(later.retryable, false);
  assert.notEqual(initial.kind, later.kind, "401 states must be distinct by phase");
});

test("403 and 404 are distinct, non-retryable, never sign-in", () => {
  const forbidden = ST.classifyPdfFailure(C.PDF_STATUS.forbidden, "initial");
  assert.equal(forbidden.kind, "forbidden");
  assert.equal(forbidden.retryable, false);
  assert.equal(forbidden.signIn, false);

  const missing = ST.classifyPdfFailure(C.PDF_STATUS.notFound, "initial");
  assert.equal(missing.kind, "missing");
  assert.equal(missing.retryable, false);
  assert.equal(missing.signIn, false);

  assert.notEqual(forbidden.kind, missing.kind);
  // Later-range variants classify the same way (except 401, covered above).
  assert.equal(ST.classifyPdfFailure(403, "later").kind, "forbidden");
  assert.equal(ST.classifyPdfFailure(404, "later").kind, "missing");
});

test("503 is a retryable temporary failure; 416/429/network fall back to retryable too", () => {
  const unavailable = ST.classifyPdfFailure(C.PDF_STATUS.unavailable, "initial");
  assert.equal(unavailable.kind, "unavailable");
  assert.equal(unavailable.retryable, true);
  assert.equal(unavailable.signIn, false);
  assert.equal(unavailable.status, 503);

  assert.equal(ST.classifyPdfFailure(C.PDF_STATUS.rangeNotSatisfiable, "later").kind, "unavailable");
  assert.equal(ST.classifyPdfFailure(429, "initial").kind, "unavailable");

  for (const weird of [null, undefined, 0, Number.NaN, 418]) {
    const state = ST.classifyPdfFailure(weird, "initial");
    assert.equal(state.kind, "unavailable", String(weird));
    assert.equal(state.retryable, true, String(weird));
    assert.equal(state.signIn, false, `must never force sign-in for ${String(weird)}`);
  }
  assert.equal(ST.classifyPdfFailure(null, "initial").status, null);
  assert.equal(ST.classifyPdfFailure(0, "later").status, null);
  assert.equal(ST.classifyPdfFailure(418, "initial").status, 418);
});

test("all classified kinds are covered by distinct static copy", () => {
  const seen = new Set();
  for (const kind of KINDS) {
    const copy = M.PDF_COPY[kind];
    assert.equal(typeof copy, "string", kind);
    assert.ok(copy.length > 0, kind);
    seen.add(copy);
  }
  for (const kind of ["loading", "ready", "preparing", "saved"]) {
    assert.ok(M.PDF_COPY[kind].length > 0, kind);
  }
  assert.equal(seen.size, KINDS.length, "each failure state needs its own message");
});

test("viewer copy leaks no URLs, keys, storage or SQL details", () => {
  const strings = [
    ...Object.values(M.PDF_COPY),
    ...Object.values(M.PDF_ACTIONS).filter((value) => typeof value === "string"),
    M.PDF_ACTIONS.canvasLabel(1),
    M.PDF_ACTIONS.pageLabel(1, 3),
  ];
  for (const value of strings) {
    assert.ok(!/https?:\/\//i.test(value), `scheme in copy: ${value}`);
    assert.ok(!/\/api\//.test(value), `endpoint path in copy: ${value}`);
    assert.ok(!/\br2\b/i.test(value), `storage token in copy: ${value}`);
    assert.ok(!/\bkey\b|\bkeys\b/i.test(value), `key mention in copy: ${value}`);
    assert.ok(!/storage|bucket|sql|select /i.test(value), `internals in copy: ${value}`);
  }
});

test("failure states themselves never carry URLs or keys", () => {
  for (const status of [401, 403, 404, 416, 429, 503, 0, null, 418]) {
    for (const phase of ["initial", "later"]) {
      const state = ST.classifyPdfFailure(status, phase);
      const json = JSON.stringify(state);
      assert.ok(!/https?:|\/api\/|storage/i.test(json), json);
      assert.ok(KINDS.includes(state.kind), json);
    }
  }
});

test("PDF.js error status extraction (classification only, message never rendered)", () => {
  const withUrl = {
    name: "ResponseException",
    status: 401,
    message: 'Unexpected server response (401) while retrieving PDF "https://internal.example/private/abc-key.pdf".',
  };
  assert.equal(ST.statusFromPdfJsError(withUrl), 401);
  // Message-only fallback (status stripped by serialization).
  assert.equal(
    ST.statusFromPdfJsError(new Error("Unexpected server response (503) while retrieving PDF.")),
    503,
  );
  assert.equal(ST.statusFromPdfJsError(new Error("network down")), null);
  assert.equal(ST.statusFromPdfJsError(null), null);
  assert.equal(ST.statusFromPdfJsError("401"), null);
  assert.equal(ST.statusFromPdfJsError({ status: "401" }), null);
});

test("render cancellation is recognized and not treated as a failure", () => {
  assert.equal(ST.isRenderCancellation({ name: "RenderingCancelledException" }), true);
  assert.equal(ST.isRenderCancellation(new Error("boom")), false);
  assert.equal(ST.isRenderCancellation(null), false);
});
