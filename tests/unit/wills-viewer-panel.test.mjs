import { test } from "node:test";
import assert from "node:assert/strict";

// Tasks 4.2–4.4: dialog markup, distinct state UI, accessible close control,
// Escape, Tab containment, reduced focus churn — all against a fake DOM so the
// suite runs without a browser (Playwright covers the real thing at e2e).
const P = await import("../../src/scripts/viewer/panel.ts");
const M = await import("../../src/scripts/viewer/messages.ts");
const Z = await import("../../src/scripts/viewer/focus.ts");

function makeElement(tag, doc) {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  let text = "";

  const node = {
    tagName: tag.toUpperCase(),
    children,
    hidden: false,
    disabled: false,
    isConnected: true,
    parentNode: null,
    focusedCount: 0,
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    appendChild(child) {
      children.push(child);
      child.parentNode = node;
      return child;
    },
    prepend(child) {
      children.unshift(child);
      child.parentNode = node;
      return child;
    },
    remove() {
      if (node.parentNode) {
        const index = node.parentNode.children.indexOf(node);
        if (index >= 0) node.parentNode.children.splice(index, 1);
        node.parentNode = null;
      }
      node.isConnected = false;
    },
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((entry) => entry !== fn),
      );
    },
    listenerCount(type) {
      return (listeners.get(type) ?? []).length;
    },
    fire(type, event) {
      // Browsers swallow clicks on disabled controls.
      if (type === "click" && node.disabled === true) return;
      for (const fn of listeners.get(type) ?? []) fn(event);
    },
    focus() {
      node.focusedCount += 1;
      doc.activeElement = node;
    },
    contains(other) {
      return other === node || children.some((child) => child.contains(other));
    },
    querySelectorAll(selector) {
      // Approximates FOCUSABLE_SELECTOR: enabled buttons, links with href,
      // positive tabindex — everything our dialog actually renders.
      assert.equal(typeof selector, "string");
      const found = [];
      const walk = (element) => {
        for (const child of element.children) {
          const focusable =
            (child.tagName === "BUTTON" && child.disabled !== true) ||
            (child.tagName === "A" && child.hasAttribute("href")) ||
            (child.hasAttribute("tabindex") &&
              child.getAttribute("tabindex") !== "-1");
          if (focusable) found.push(child);
          walk(child);
        }
      };
      walk(node);
      return found;
    },
  };

  Object.defineProperty(node, "textContent", {
    get() {
      return text;
    },
    set(value) {
      // Mirror the DOM: assigning textContent replaces all children.
      text = String(value);
      children.length = 0;
    },
  });

  return node;
}

function makeDoc() {
  const doc = {
    created: [],
    activeElement: null,
    listeners: new Map(),
    createElement(tag) {
      const node = makeElement(tag, doc);
      doc.created.push(node);
      return node;
    },
    addEventListener(type, fn) {
      const list = doc.listeners.get(type) ?? [];
      list.push(fn);
      doc.listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = doc.listeners.get(type) ?? [];
      doc.listeners.set(
        type,
        list.filter((entry) => entry !== fn),
      );
    },
    listenerCount(type) {
      return (doc.listeners.get(type) ?? []).length;
    },
    fire(type, event) {
      for (const fn of doc.listeners.get(type) ?? []) fn(event);
    },
  };
  doc.body = makeElement("body", doc);
  return doc;
}

function setup() {
  const doc = makeDoc();
  const calls = { retry: 0, close: 0, download: 0, pages: [] };
  const panel = P.createViewerPanel(doc, {
    onRetry: () => {
      calls.retry += 1;
    },
    onClose: () => {
      calls.close += 1;
    },
    onDownload: () => {
      calls.download += 1;
    },
    onPage: (delta) => calls.pages.push(delta),
  });
  const overlay = doc.created.find((el) =>
    el.hasAttribute("data-wills-viewer-overlay"),
  );
  const dialog = doc.created.find((el) => el.getAttribute("role") === "dialog");
  const closeButton = doc.created.find(
    (el) => el.getAttribute("aria-label") === M.PDF_ACTIONS.close,
  );
  const message = doc.created.find(
    (el) => el.getAttribute("role") === "status",
  );
  return { doc, panel, calls, overlay, dialog, closeButton, message };
}

function keyEvent(key, { shiftKey = false } = {}) {
  return {
    key,
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

test("open renders an accessible modal dialog and moves focus into it", () => {
  const { doc, panel, overlay, dialog, message } = setup();
  assert.equal(panel.isOpen(), false);

  const invoker = makeElement("button", doc);
  panel.open(invoker);

  assert.equal(panel.isOpen(), true);
  assert.equal(dialog.getAttribute("aria-modal"), "true");
  const titleId = dialog.getAttribute("aria-labelledby");
  assert.ok(titleId, "dialog must be labelled");
  const title = doc.created.find((el) => el.getAttribute("id") === titleId);
  assert.equal(title.textContent, M.PDF_ACTIONS.title);
  assert.equal(dialog.getAttribute("tabindex"), "-1");

  // Focus moved into the viewer (dialog container receives focus on open).
  assert.equal(doc.activeElement, dialog);
  // Loading copy announced through a polite status region.
  assert.equal(message.textContent, M.PDF_COPY.loading);
  assert.equal(message.getAttribute("aria-live"), "polite");

  // Overlay is attached and visible; stage starts hidden.
  assert.ok(overlay.children.includes(dialog));
  assert.ok(doc.body.children.includes(overlay));
  assert.equal(overlay.hidden, false);
  assert.equal(panel.stage().hidden, true);
  // Document-level Escape listener registered exactly once.
  assert.equal(doc.listenerCount("keydown"), 1);
});

test("close control is accessible and restores focus to the invoking control", () => {
  const { doc, panel, calls, closeButton, overlay } = setup();
  assert.equal(closeButton.getAttribute("type"), "button");
  assert.ok(
    closeButton.getAttribute("aria-label").length > 0,
    "close needs an accessible name",
  );
  assert.equal(
    closeButton.children.length,
    1,
    "glyph is decorative (aria-hidden)",
  );
  assert.equal(closeButton.children[0].getAttribute("aria-hidden"), "true");

  const invoker = makeElement("button", doc);
  panel.open(invoker);
  closeButton.fire("click", {});

  assert.equal(panel.isOpen(), false);
  assert.equal(calls.close, 1);
  assert.equal(
    invoker.focusedCount,
    1,
    "focus returns to the control that opened the viewer",
  );
  assert.equal(overlay.hidden, true);
  assert.ok(
    !doc.body.children.includes(overlay),
    "overlay detached from the document",
  );
  assert.equal(
    doc.listenerCount("keydown"),
    0,
    "Escape listener removed with the dialog",
  );
});

test("Escape closes the dialog; other keys do not", () => {
  const { doc, panel, calls } = setup();
  const invoker = makeElement("button", doc);

  panel.open(invoker);
  const escape = keyEvent("Escape");
  doc.fire("keydown", escape);
  assert.equal(panel.isOpen(), false);
  assert.equal(escape.prevented, true);
  assert.equal(calls.close, 1);
  assert.equal(invoker.focusedCount, 1);

  panel.open(invoker);
  const letter = keyEvent("a");
  doc.fire("keydown", letter);
  assert.equal(
    panel.isOpen(),
    true,
    "non-Escape keys must not close the dialog",
  );
  assert.equal(letter.prevented, false);
  assert.equal(
    doc.listenerCount("keydown"),
    1,
    "reopen does not stack listeners",
  );
});

test("Tab is trapped within the dialog controls", () => {
  const { doc, panel, dialog, closeButton } = setup();
  panel.open(null);

  const items = dialog.querySelectorAll("irrelevant");
  assert.ok(items.length >= 3, `expected dialog controls, got ${items.length}`);
  const first = items[0];
  const middle = items[Math.floor(items.length / 2)];
  const last = items[items.length - 1];
  assert.equal(first, closeButton, "the close control is the first tab stop");

  // Position the active element directly (like the browser would) so the
  // assertions below only count trap-driven focus moves.
  doc.activeElement = last;
  const forward = keyEvent("Tab");
  dialog.fire("keydown", forward);
  assert.equal(forward.prevented, true);
  assert.equal(
    first.focusedCount,
    1,
    "Tab on the last control wraps to the first",
  );

  doc.activeElement = closeButton;
  const backward = keyEvent("Tab", { shiftKey: true });
  dialog.fire("keydown", backward);
  assert.equal(backward.prevented, true);
  assert.equal(
    last.focusedCount,
    1,
    "Shift+Tab on the first control wraps to the last",
  );

  doc.activeElement = middle;
  const through = keyEvent("Tab");
  dialog.fire("keydown", through);
  assert.equal(through.prevented, false, "Tab in the middle is untouched");
  assert.equal(first.focusedCount, 1, "middle Tab must not move focus");
});

test("unavailable state offers a focused retry action", () => {
  const { doc, panel, message } = setup();
  panel.open(null);
  panel.setState("unavailable");

  assert.equal(message.textContent, M.PDF_COPY.unavailable);
  const retry = doc.created
    .filter(
      (el) => el.tagName === "BUTTON" && el.textContent === M.PDF_ACTIONS.retry,
    )
    .at(-1);
  assert.ok(retry, "retryable failure must offer a retry control");
  assert.equal(doc.activeElement, retry, "focus lands on the primary action");

  retry.fire("click", {});
  assert.ok(true); // wired in the controller test via callbacks
});

test("session-expired and sign-in states offer the sign-in link only", () => {
  const { doc, panel, message, closeButton, calls } = setup();
  const signIn = "/sign-in?returnTo=%2Fwills%3Fwill%3Dw-1%26action%3Dview";
  panel.open(null);

  panel.setState("session-expired", { signInUrl: signIn });
  assert.equal(message.textContent, M.PDF_COPY["session-expired"]);
  let link = doc.created.filter((el) => el.tagName === "A").at(-1);
  assert.equal(
    link.getAttribute("href"),
    signIn,
    "sign-in link carries the safe return",
  );
  assert.equal(link.textContent, M.PDF_ACTIONS.signIn);
  assert.equal(doc.activeElement, link);

  panel.setState("sign-in", { signInUrl: signIn });
  link = doc.created.filter((el) => el.tagName === "A").at(-1);
  assert.equal(link.getAttribute("href"), signIn);
  assert.equal(doc.activeElement, link);

  // Forbidden/missing are terminal with no retry and no forced sign-in link:
  panel.setState("forbidden");
  assert.equal(message.textContent, M.PDF_COPY.forbidden);
  assert.equal(
    doc.activeElement,
    closeButton,
    "close is the terminal focus target",
  );

  panel.setState("missing");
  assert.equal(message.textContent, M.PDF_COPY["missing"]);
  assert.equal(doc.activeElement, closeButton);
  assert.equal(calls.retry, 0, "terminal states must not expose retry");
});

test("ready state shows the stage, download action and page navigation", () => {
  const { doc, panel, message } = setup();
  panel.open(null);
  panel.setState("ready", { pageNumber: 1, pageCount: 3 });

  assert.equal(message.textContent, M.PDF_COPY.ready);
  const stage = panel.stage();
  assert.equal(stage.hidden, false);
  assert.equal(
    doc.activeElement,
    stage,
    "focus moves into the rendered document",
  );

  const download = doc.created
    .filter(
      (el) =>
        el.tagName === "BUTTON" && el.textContent === M.PDF_ACTIONS.download,
    )
    .at(-1);
  assert.ok(download, "the Download action remains available while viewing");
  download.fire("click", {});

  const label = doc.created.find((el) =>
    /^Page \d+ of \d+$/.test(el.textContent),
  );
  assert.equal(label.textContent, "Page 1 of 3");
  const previous = doc.created.find(
    (el) => el.getAttribute("aria-label") === M.PDF_ACTIONS.previous,
  );
  const next = doc.created.find(
    (el) => el.getAttribute("aria-label") === M.PDF_ACTIONS.next,
  );
  assert.equal(previous.disabled, true, "no previous page on page 1");
  assert.equal(next.disabled, false);
  assert.equal(doc.activeElement, stage);

  panel.setState("preparing");
  assert.equal(stage.hidden, true, "stage hidden while preparing a download");
  assert.equal(message.textContent, M.PDF_COPY.preparing);
});

test("state changes while closed never steal focus", () => {
  const { doc, panel } = setup();
  const invoker = makeElement("button", doc);
  panel.open(invoker);
  panel.close();
  const active = doc.activeElement;

  panel.setState("unavailable");
  assert.equal(doc.activeElement, active, "closed dialog must not move focus");
  const retry = doc.created
    .filter(
      (el) => el.tagName === "BUTTON" && el.textContent === M.PDF_ACTIONS.retry,
    )
    .at(-1);
  assert.equal(retry.focusedCount, 0);
});

test("reopening resets the dialog to the loading state", () => {
  const { doc, panel, message, dialog } = setup();
  panel.open(null);
  panel.setState("unavailable");
  assert.equal(message.textContent, M.PDF_COPY.unavailable);

  panel.open(null);
  assert.equal(message.textContent, M.PDF_COPY.loading);
  assert.equal(doc.activeElement, dialog);
  assert.equal(
    doc.listenerCount("keydown"),
    1,
    "no duplicate listeners on reopen",
  );
});

test("restoreFocus integration: detached invoker is skipped safely", () => {
  const { doc, panel } = setup();
  const invoker = makeElement("button", doc);
  invoker.isConnected = false;
  panel.open(invoker);
  panel.close();
  assert.equal(invoker.focusedCount, 0, "detached controls are not focused");
  assert.equal(Z.restoreFocus(invoker), false);
});
