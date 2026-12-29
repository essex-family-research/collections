import { test } from "node:test";
import assert from "node:assert/strict";

// Task 4.2: control interpretation + disabled state for hasPdf=false,
// driven only by the frozen VIEWER_ATTR contract.
const K = await import("../../src/scripts/viewer/controls.ts");
const C = await import("../../src/lib/wills/contracts.ts");

function fakeControl(attrs = {}) {
  const store = new Map(Object.entries(attrs));
  return {
    store,
    getAttribute: (name) => (store.has(name) ? store.get(name) : null),
    setAttribute: (name, value) => store.set(name, String(value)),
    removeAttribute: (name) => store.delete(name),
  };
}

test("readControl maps VIEWER_ATTR contract attributes", () => {
  assert.deepEqual(
    K.readControl(
      fakeControl({
        [C.VIEWER_ATTR.action]: "view",
        [C.VIEWER_ATTR.willId]: "will-1",
        [C.VIEWER_ATTR.hasPdf]: "true",
      }),
    ),
    { willId: "will-1", action: "view", hasPdf: true },
  );

  assert.deepEqual(
    K.readControl(
      fakeControl({
        [C.VIEWER_ATTR.action]: "download",
        [C.VIEWER_ATTR.willId]: "will-1",
        [C.VIEWER_ATTR.hasPdf]: "false",
      }),
    ),
    { willId: "will-1", action: "download", hasPdf: false },
  );

  // Unknown action / empty id are rejected; missing hasPdf assumes available.
  assert.deepEqual(
    K.readControl(fakeControl({ [C.VIEWER_ATTR.action]: "print", [C.VIEWER_ATTR.willId]: "" })),
    { willId: null, action: null, hasPdf: true },
  );
  assert.deepEqual(K.readControl(fakeControl({ [C.VIEWER_ATTR.action]: "view" })), {
    willId: null,
    action: "view",
    hasPdf: true,
  });
});

test("controlAvailability explains the missing-PDF state", () => {
  assert.deepEqual(K.controlAvailability(true), { enabled: true, reason: null });
  const unavailable = K.controlAvailability(false);
  assert.equal(unavailable.enabled, false);
  assert.equal(typeof unavailable.reason, "string");
  assert.ok(unavailable.reason.length > 0, "the UI must explain why");
  assert.ok(!/https?:|\/api\/|storage/i.test(unavailable.reason), unavailable.reason);
});

test("applyDisabledState disables buttons natively and anchors via aria", () => {
  // Button-like element (has a boolean `disabled` property).
  const button = Object.assign(fakeControl(), { disabled: false });
  K.applyDisabledState(button);
  assert.equal(button.disabled, true);
  assert.equal(button.getAttribute("title"), K.PDF_UNAVAILABLE_REASON);

  // Anchor-like element (no `disabled` property).
  const anchor = fakeControl();
  K.applyDisabledState(anchor);
  assert.equal(anchor.getAttribute("aria-disabled"), "true");
  assert.equal(anchor.getAttribute("title"), K.PDF_UNAVAILABLE_REASON);
});

test("applyDisabledState never clobbers existing labels or explanations", () => {
  const labelled = fakeControl({
    "aria-label": "View original PDF",
    title: "Custom tooltip",
  });
  K.applyDisabledState(labelled);
  assert.equal(labelled.getAttribute("aria-label"), "View original PDF");
  assert.equal(labelled.getAttribute("title"), "Custom tooltip");

  assert.equal(K.applyDisabledState(null), undefined);
});
