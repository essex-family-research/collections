/**
 * Focus helpers for the viewer dialog (task 4.4: keyboard operation, focus
 * containment, focus restoration to the invoking control on close).
 */

/**
 * Focusable descendants of the dialog. `tabindex="-1"` elements (the dialog
 * container itself, the stage) are excluded so the trap only cycles through
 * real controls.
 */
export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableWithin(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
}

export interface TabTrapEvent {
  key: string;
  shiftKey?: boolean;
  preventDefault(): void;
}

/**
 * Keep Tab / Shift+Tab cycling inside `container`. Focus escaping (including
 * arriving from outside, e.g. browser chrome) is pulled back to the first or
 * last control.
 */
export function handleTabTrap(
  container: HTMLElement,
  active: Element | null,
  event: TabTrapEvent,
): void {
  if (event.key !== "Tab") return;
  const items = focusableWithin(container);
  if (items.length === 0) {
    event.preventDefault();
    return;
  }
  const first = items[0] as HTMLElement;
  const last = items[items.length - 1] as HTMLElement;
  const inside = active !== null && container.contains(active);

  if (!inside) {
    event.preventDefault();
    (event.shiftKey === true ? last : first).focus();
    return;
  }
  if (event.shiftKey === true && active === first) {
    event.preventDefault();
    last.focus();
    return;
  }
  if (event.shiftKey !== true && active === last) {
    event.preventDefault();
    first.focus();
  }
}

export interface RestorableFocus {
  focus(): void;
  isConnected?: boolean;
}

/**
 * Return focus to the control that opened the viewer, unless it has been
 * detached from the document in the meantime.
 */
export function restoreFocus(target: RestorableFocus | null | undefined): boolean {
  if (!target) return false;
  if (target.isConnected === false) return false;
  target.focus();
  return true;
}
