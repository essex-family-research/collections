/**
 * Delegated View/Download binding (tasks 4.2/4.4) — the DOM bridge from
 * lane A's rendered controls (`VIEWER_ATTR`) to the viewer controller.
 *
 * `initWillViewer` (index.ts) calls this with the page-level root; idempotency
 * is guaranteed by a module-level WeakSet plus a visible
 * `data-wills-viewer-bound` marker attribute on the bound root.
 *
 * Kept free of CSS imports and PDF.js so unit tests can import it under Node's
 * type stripping with mocked DOM events.
 */
import { VIEWER_ATTR, type WillAction } from "../../lib/wills/contracts.ts";
import { applyDisabledState, readControl } from "./controls.ts";

export interface ViewerActivation {
  willId: string;
  action: WillAction;
  invoker: Element;
}

export type ViewerActivator = (activation: ViewerActivation) => void;

const CONTROL_SELECTOR = `[${VIEWER_ATTR.action}]`;
const UNAVAILABLE_SELECTOR = `[${VIEWER_ATTR.hasPdf}="false"]`;
const NOOP_UNBIND = () => {};

const boundRoots = new WeakSet<ParentNode>();

export function bindWillViewer(
  root: ParentNode,
  activate: ViewerActivator,
): () => void {
  if (boundRoots.has(root)) return NOOP_UNBIND;
  boundRoots.add(root);
  markBound(root);
  normalizeDisabled(root);
  // Document, Element and DocumentFragment are EventTargets, but the frozen
  // `ParentNode` parameter type does not expose the listener methods.
  const emitter = root as ParentNode & EventTarget;

  const onClick = (event: Event): void => {
    const target = event.target;
    if (
      target === null ||
      typeof (target as Partial<Element>).closest !== "function"
    )
      return;
    const control = (target as Element).closest<Element>(CONTROL_SELECTOR);
    if (control === null) return;
    const contains = (root as Partial<Node>).contains;
    if (typeof contains === "function" && !contains.call(root, control)) return;

    const info = readControl(control);
    if (info.action === null || info.willId === null) return;

    // Delegated listeners never navigate (controls may be anchors).
    event.preventDefault();
    if (!info.hasPdf) {
      applyDisabledState(control);
      return;
    }
    activate({ willId: info.willId, action: info.action, invoker: control });
  };

  emitter.addEventListener("click", onClick);

  // Lane A may re-render card lists after init; catch controls that appear
  // later so the disabled state + explanation never depends on render order.
  // (Guarded: Node unit tests run without a MutationObserver global.)
  const observer =
    typeof globalThis.MutationObserver === "function"
      ? new globalThis.MutationObserver((records) => {
          for (const record of records) {
            for (const node of Array.from(record.addedNodes)) {
              disableWithin(node);
            }
          }
        })
      : null;
  observer?.observe(root as Node, { childList: true, subtree: true });

  return () => {
    boundRoots.delete(root);
    emitter.removeEventListener("click", onClick);
    observer?.disconnect();
    unmarkBound(root);
  };
}

/** Visible marker so tests/humans can see a root has been bound. */
function markBound(root: ParentNode): void {
  const asElement = root as Partial<Element> & Partial<Document>;
  if (typeof asElement.setAttribute === "function") {
    (root as Element).setAttribute(VIEWER_ATTR.bound, "");
    return;
  }
  asElement.documentElement?.setAttribute?.(VIEWER_ATTR.bound, "");
}

function unmarkBound(root: ParentNode): void {
  const asElement = root as Partial<Element> & Partial<Document>;
  if (typeof asElement.removeAttribute === "function") {
    (root as Element).removeAttribute(VIEWER_ATTR.bound);
    return;
  }
  asElement.documentElement?.removeAttribute?.(VIEWER_ATTR.bound);
}

/** Enforce `data-has-pdf="false"` controls at bind time (spec: Missing PDF). */
function normalizeDisabled(root: ParentNode): void {
  disableWithin(root);
}

/** Disable an added subtree's unavailable controls (mutated-in markup). */
function disableWithin(node: Node): void {
  // The initial root is usually Document (nodeType 9), while MutationObserver
  // additions are Elements (nodeType 1). Both can contain unavailable controls.
  if (node.nodeType === 1) {
    const element = node as Element;
    if (element.matches(UNAVAILABLE_SELECTOR)) applyDisabledState(element);
  }
  const parent = node as ParentNode;
  if (typeof parent.querySelectorAll === "function") {
    for (const nested of Array.from(
      parent.querySelectorAll(UNAVAILABLE_SELECTOR),
    )) {
      applyDisabledState(nested);
    }
  }
}
