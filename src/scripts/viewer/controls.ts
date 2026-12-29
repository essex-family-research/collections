/**
 * View/Download control reading and the `hasPdf=false` disabled state
 * (task 4.2). Attribute names come from the frozen `VIEWER_ATTR` contract;
 * lane A renders the markup, this module only interprets and hardens it.
 */
import { VIEWER_ATTR, type WillAction } from "../../lib/wills/contracts.ts";

/** Explanation for records without an available PDF (spec: Missing PDF). */
export const PDF_UNAVAILABLE_REASON = "No PDF is available for this record yet.";

export interface ControlInfo {
  willId: string | null;
  action: WillAction | null;
  /** `false` only when `data-has-pdf="false"`; a missing attribute assumes available. */
  hasPdf: boolean;
}

interface AttributeSource {
  getAttribute(name: string): string | null;
}

export function readControl(el: AttributeSource): ControlInfo {
  const rawAction = el.getAttribute(VIEWER_ATTR.action);
  const action: WillAction | null =
    rawAction === "view" || rawAction === "download" ? rawAction : null;
  const rawWillId = el.getAttribute(VIEWER_ATTR.willId);
  return {
    willId: rawWillId !== null && rawWillId.length > 0 ? rawWillId : null,
    action,
    hasPdf: el.getAttribute(VIEWER_ATTR.hasPdf) !== "false",
  };
}

export interface ControlAvailability {
  enabled: boolean;
  reason: string | null;
}

export function controlAvailability(hasPdf: boolean): ControlAvailability {
  return hasPdf
    ? { enabled: true, reason: null }
    : { enabled: false, reason: PDF_UNAVAILABLE_REASON };
}

interface DisablableElement extends AttributeSource {
  setAttribute(name: string, value: string): void;
  removeAttribute?(name: string): void;
  disabled?: boolean;
}

/**
 * Enforce the disabled state on a `hasPdf=false` control: native `disabled`
 * for form controls, `aria-disabled` for anything else (e.g. anchors), plus a
 * title explanation. Existing labels (`aria-label`) are never overwritten.
 */
export function applyDisabledState(el: DisablableElement | null): void {
  if (el === null) return;
  if (typeof el.disabled === "boolean") {
    el.disabled = true;
  } else {
    el.setAttribute("aria-disabled", "true");
  }
  if (el.getAttribute("title") === null) {
    el.setAttribute("title", PDF_UNAVAILABLE_REASON);
  }
}
