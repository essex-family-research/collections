import { test } from "node:test";
import assert from "node:assert/strict";

// Tasks 4.1/4.2: delegated, idempotent binding over lane A's VIEWER_ATTR
// controls, with the hasPdf=false disabled state enforced at bind time.
const B = await import("../../src/scripts/viewer/bind.ts");
const C = await import("../../src/lib/wills/contracts.ts");

function fakeRoot() {
  return {
    listeners: new Map(),
    attrs: new Map(),
    queryResults: [],
    addEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) ?? [];
      this.listeners.set(
        type,
        list.filter((listener) => listener !== fn),
      );
    },
    setAttribute(name, value) {
      this.attrs.set(name, String(value));
    },
    removeAttribute(name) {
      this.attrs.delete(name);
    },
    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    },
    contains(el) {
      return el !== null && el.__root === this;
    },
    querySelectorAll() {
      return this.queryResults;
    },
    listenerCount(type) {
      return (this.listeners.get(type) ?? []).length;
    },
    fire(type, event) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    },
  };
}

function fakeControl(root, attrs = {}, { disabled = undefined } = {}) {
  const store = new Map(Object.entries(attrs));
  const control = {
    __root: root,
    __matches: true,
    nodeType: 1,
    ...(disabled === undefined ? {} : { disabled }),
    getAttribute: (name) => (store.has(name) ? store.get(name) : null),
    setAttribute: (name, value) => store.set(name, String(value)),
    removeAttribute: (name) => store.delete(name),
    matches(selector) {
      return (
        selector.includes("data-has-pdf") &&
        store.get("data-has-pdf") === "false"
      );
    },
    querySelectorAll() {
      return [];
    },
    closest() {
      return control.__matches ? control : null;
    },
  };
  return control;
}

function clickEvent(target) {
  return {
    target,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

const VIEW_ATTRS = {
  [C.VIEWER_ATTR.action]: "view",
  [C.VIEWER_ATTR.willId]: "w-1",
  [C.VIEWER_ATTR.hasPdf]: "true",
};

test("binding is idempotent: repeated calls never double-bind", () => {
  const root = fakeRoot();
  const firstActivations = [];
  B.bindWillViewer(root, (activation) => firstActivations.push(activation));
  // Second init (e.g. lane A re-running) must be a no-op even with a new handler.
  B.bindWillViewer(root, () => {
    throw new Error("second binding must never run");
  });

  assert.equal(
    root.listenerCount("click"),
    1,
    "exactly one delegated listener",
  );
  assert.equal(
    root.getAttribute(C.VIEWER_ATTR.bound),
    "",
    "bound marker is visible on the root",
  );

  root.fire("click", clickEvent(fakeControl(root, VIEW_ATTRS)));
  assert.equal(firstActivations.length, 1, "one activation per click");
});

test("unbind removes the listener and marker; rebind works afterwards", () => {
  const root = fakeRoot();
  const unbind = B.bindWillViewer(root, () => {});
  assert.equal(root.listenerCount("click"), 1);
  unbind();
  assert.equal(root.listenerCount("click"), 0);
  assert.equal(root.getAttribute(C.VIEWER_ATTR.bound), null);

  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));
  assert.equal(root.listenerCount("click"), 1);
  root.fire("click", clickEvent(fakeControl(root, VIEW_ATTRS)));
  assert.equal(activations.length, 1);
});

test("View activation carries willId, action and the invoking control", () => {
  const root = fakeRoot();
  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));

  const control = fakeControl(root, VIEW_ATTRS, { disabled: false });
  const event = clickEvent(control);
  root.fire("click", event);

  assert.equal(activations.length, 1);
  assert.equal(activations[0].willId, "w-1");
  assert.equal(activations[0].action, "view");
  assert.equal(activations[0].invoker, control);
  assert.equal(event.prevented, true, "anchor defaults must be suppressed");
});

test("Download activation uses the download action", () => {
  const root = fakeRoot();
  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));

  const control = fakeControl(root, {
    [C.VIEWER_ATTR.action]: "download",
    [C.VIEWER_ATTR.willId]: "w-2",
    [C.VIEWER_ATTR.hasPdf]: "true",
  });
  root.fire("click", clickEvent(control));

  assert.equal(activations.length, 1);
  assert.equal(activations[0].action, "download");
  assert.equal(activations[0].willId, "w-2");
});

test("hasPdf=false never activates: the control is disabled with an explanation", () => {
  const root = fakeRoot();
  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));

  const button = fakeControl(
    root,
    { ...VIEW_ATTRS, [C.VIEWER_ATTR.hasPdf]: "false" },
    { disabled: false },
  );
  const event = clickEvent(button);
  root.fire("click", event);

  assert.equal(activations.length, 0, "no request may start without a PDF");
  assert.equal(event.prevented, true);
  assert.equal(button.disabled, true, "button becomes natively disabled");
  assert.equal(
    button.getAttribute("title"),
    "No PDF is available for this record yet.",
  );
});

test("bind-time normalization disables pre-rendered hasPdf=false controls", () => {
  const root = fakeRoot();
  const unavailableButton = fakeControl(
    root,
    { [C.VIEWER_ATTR.action]: "view", [C.VIEWER_ATTR.hasPdf]: "false" },
    { disabled: false },
  );
  const unavailableAnchor = fakeControl(root, {
    [C.VIEWER_ATTR.action]: "download",
    [C.VIEWER_ATTR.hasPdf]: "false",
  });
  root.queryResults = [unavailableButton, unavailableAnchor];

  B.bindWillViewer(root, () => {});

  assert.equal(unavailableButton.disabled, true);
  assert.equal(unavailableAnchor.getAttribute("aria-disabled"), "true");
  assert.equal(
    unavailableAnchor.getAttribute("title"),
    "No PDF is available for this record yet.",
  );
});

test("controls with a missing will id or unknown action are ignored", () => {
  const root = fakeRoot();
  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));

  const noId = fakeControl(root, { [C.VIEWER_ATTR.action]: "view" });
  const noIdEvent = clickEvent(noId);
  root.fire("click", noIdEvent);
  assert.equal(activations.length, 0);
  assert.equal(
    noIdEvent.prevented,
    false,
    "unrelated controls keep their defaults",
  );

  const unknownAction = fakeControl(root, {
    [C.VIEWER_ATTR.action]: "print",
    [C.VIEWER_ATTR.willId]: "w-1",
  });
  const unknownEvent = clickEvent(unknownAction);
  root.fire("click", unknownEvent);
  assert.equal(activations.length, 0);
  assert.equal(unknownEvent.prevented, false);
});

test("controls outside the bound root, foreign subtrees and plain clicks are ignored", () => {
  const root = fakeRoot();
  const activations = [];
  B.bindWillViewer(root, (activation) => activations.push(activation));

  const outside = { closest: () => null };
  const outsideEvent = clickEvent(outside);
  root.fire("click", outsideEvent);
  assert.equal(activations.length, 0);
  assert.equal(outsideEvent.prevented, false);

  const foreignRoot = fakeRoot();
  const foreign = fakeControl(foreignRoot, VIEW_ATTRS);
  const foreignEvent = clickEvent(foreign);
  root.fire("click", foreignEvent);
  assert.equal(
    activations.length,
    0,
    "controls outside the bound root must not fire",
  );
  assert.equal(foreignEvent.prevented, false);
});

test("controls injected after init are normalized via MutationObserver", () => {
  const created = [];
  globalThis.MutationObserver = class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.disconnected = false;
      created.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.disconnected = true;
    }
  };

  try {
    const root = fakeRoot();
    const unbind = B.bindWillViewer(root, () => {});

    assert.equal(created.length, 1, "an observer is attached for late renders");
    assert.equal(created[0].target, root);
    assert.deepEqual(created[0].options, { childList: true, subtree: true });

    // A card list re-rendered after init drops in a fresh unavailable control.
    const late = fakeControl(
      root,
      { [C.VIEWER_ATTR.action]: "view", [C.VIEWER_ATTR.hasPdf]: "false" },
      { disabled: false },
    );
    created[0].callback([{ addedNodes: [late] }]);
    assert.equal(
      late.disabled,
      true,
      "late-rendered controls are disabled too",
    );
    assert.equal(
      late.getAttribute("title"),
      "No PDF is available for this record yet.",
    );

    // Non-element nodes are ignored without throwing.
    created[0].callback([{ addedNodes: [{ nodeType: 3 }] }]);

    unbind();
    assert.equal(
      created[0].disconnected,
      true,
      "unbind disconnects the observer",
    );
  } finally {
    delete globalThis.MutationObserver;
  }
});
