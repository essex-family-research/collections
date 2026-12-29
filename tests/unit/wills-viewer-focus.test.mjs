import { test } from "node:test";
import assert from "node:assert/strict";

// Task 4.4: focus containment (Tab trap) and focus restoration helpers.
const Z = await import("../../src/scripts/viewer/focus.ts");

function fakeFocusable(name, { focusable = true } = {}) {
  return {
    name,
    focusable,
    focusedCount: 0,
    focus() {
      this.focusedCount += 1;
    },
  };
}

function fakeContainer(elements) {
  return {
    querySelectorAll(selector) {
      assert.equal(selector, Z.FOCUSABLE_SELECTOR, "must query with the documented selector");
      return elements.filter((element) => element.focusable);
    },
    contains(node) {
      return elements.includes(node);
    },
  };
}

let preventedCount = 0;
function tabEvent({ shiftKey = false, key = "Tab" } = {}) {
  const event = {
    key,
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
      preventedCount += 1;
    },
  };
  return event;
}

test("focusableWithin keeps document order and skips disabled/-1 targets", () => {
  const first = fakeFocusable("close");
  const disabled = fakeFocusable("disabled", { focusable: false });
  const last = fakeFocusable("retry");
  const result = Z.focusableWithin(fakeContainer([first, disabled, last]));
  assert.deepEqual(result, [first, last]);
});

test("Tab wraps from last to first inside the dialog", () => {
  const first = fakeFocusable("close");
  const middle = fakeFocusable("stage-btn");
  const last = fakeFocusable("retry");
  const container = fakeContainer([first, middle, last]);

  const event = tabEvent();
  Z.handleTabTrap(container, last, event);
  assert.equal(event.prevented, true, "Tab at the end must be contained");
  assert.equal(first.focusedCount, 1);
  assert.equal(middle.focusedCount, 0);
});

test("Shift+Tab wraps from first to last", () => {
  const first = fakeFocusable("close");
  const last = fakeFocusable("retry");
  const container = fakeContainer([first, last]);

  const event = tabEvent({ shiftKey: true });
  Z.handleTabTrap(container, first, event);
  assert.equal(event.prevented, true);
  assert.equal(last.focusedCount, 1);
});

test("Tab in the middle is left to the browser", () => {
  const first = fakeFocusable("close");
  const middle = fakeFocusable("mid");
  const last = fakeFocusable("retry");
  const container = fakeContainer([first, middle, last]);

  const event = tabEvent();
  Z.handleTabTrap(container, middle, event);
  assert.equal(event.prevented, false);
  assert.equal(first.focusedCount, 0);
  assert.equal(last.focusedCount, 0);
});

test("focus arriving from outside the dialog is pulled back inside", () => {
  const first = fakeFocusable("close");
  const last = fakeFocusable("retry");
  const container = fakeContainer([first, last]);

  const forward = tabEvent();
  Z.handleTabTrap(container, null, forward);
  assert.equal(forward.prevented, true);
  assert.equal(first.focusedCount, 1);

  const backward = tabEvent({ shiftKey: true });
  Z.handleTabTrap(container, fakeFocusable("outside"), backward);
  assert.equal(backward.prevented, true);
  assert.equal(last.focusedCount, 1);
});

test("a dialog with no focusable controls swallows Tab", () => {
  const container = fakeContainer([]);
  const event = tabEvent();
  Z.handleTabTrap(container, null, event);
  assert.equal(event.prevented, true);
});

test("non-Tab keys never get intercepted", () => {
  const container = fakeContainer([fakeFocusable("close")]);
  const event = tabEvent({ key: "Enter" });
  Z.handleTabTrap(container, null, event);
  assert.equal(event.prevented, false);
});

test("restoreFocus returns focus to the invoking control when still connected", () => {
  const invoker = fakeFocusable("view-control");
  assert.equal(Z.restoreFocus(invoker), true);
  assert.equal(invoker.focusedCount, 1);

  const detached = Object.assign(fakeFocusable("gone"), { isConnected: false });
  assert.equal(Z.restoreFocus(detached), false);
  assert.equal(detached.focusedCount, 0);

  assert.equal(Z.restoreFocus(null), false);
  assert.equal(Z.restoreFocus(undefined), false);
});
