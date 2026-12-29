/**
 * Viewer dialog (tasks 4.2–4.4): state messages, distinct retry/sign-in
 * actions, accessible close control, focus containment and focus restoration.
 *
 * DOM surface is kept minimal and built with `createElement` + attributes only
 * — no `innerHTML`, no inline styles — so a strict `style-src 'self'` CSP holds
 * (styling lives in `panel.css`, imported by `index.ts`). All strings come
 * from `messages.ts` (static copy, never private details).
 */
import { handleTabTrap, restoreFocus } from "./focus.ts";
import { PDF_ACTIONS, PDF_COPY, type PanelStateKind } from "./messages.ts";

export interface PanelSetStateOptions {
  /** Encoded sign-in URL for `sign-in` / `session-expired` states. */
  signInUrl?: string | null;
  pageNumber?: number;
  pageCount?: number;
}

export interface PanelCallbacks {
  onRetry(): void;
  onClose(): void;
  onDownload?(): void;
  onPage?(delta: number): void;
}

export interface ViewerPanel {
  /** Open (or reset) the dialog; focus moves to the dialog container. */
  open(invoker: Element | null): void;
  /** Render a state: message, actions, stage visibility, then focus target. */
  setState(kind: PanelStateKind, options?: PanelSetStateOptions): void;
  /** Mount point for the rendered PDF canvas (owned by the controller). */
  stage(): HTMLElement;
  close(): void;
  isOpen(): boolean;
}

let panelSequence = 0;

export function createViewerPanel(
  doc: Document,
  callbacks: PanelCallbacks,
): ViewerPanel {
  panelSequence += 1;
  const titleId = `wills-viewer-${panelSequence}-title`;

  const overlay = doc.createElement("div");
  overlay.setAttribute("data-wills-viewer-overlay", "");
  overlay.hidden = true;

  const dialog = doc.createElement("div");
  dialog.setAttribute("data-wills-viewer", "");
  dialog.setAttribute("data-wills-viewer-dialog", "");
  dialog.setAttribute("class", "wills-viewer");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", titleId);
  dialog.setAttribute("tabindex", "-1");

  const bar = doc.createElement("div");
  bar.setAttribute("class", "wills-viewer__bar");

  const title = doc.createElement("span");
  title.setAttribute("id", titleId);
  title.setAttribute("class", "wills-viewer__title");
  title.textContent = PDF_ACTIONS.title;

  const closeButton = doc.createElement("button");
  closeButton.setAttribute("type", "button");
  closeButton.setAttribute("class", "wills-viewer__close");
  closeButton.setAttribute("aria-label", PDF_ACTIONS.close);
  const closeGlyph = doc.createElement("span");
  closeGlyph.setAttribute("aria-hidden", "true");
  closeGlyph.textContent = "✕";
  closeButton.appendChild(closeGlyph);
  closeButton.addEventListener("click", () => close());

  bar.appendChild(title);
  bar.appendChild(closeButton);

  const body = doc.createElement("div");
  body.setAttribute("class", "wills-viewer__body");

  const message = doc.createElement("p");
  message.setAttribute("class", "wills-viewer__message");
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");

  const actions = doc.createElement("div");
  actions.setAttribute("class", "wills-viewer__actions");

  const stage = doc.createElement("div");
  stage.setAttribute("class", "wills-viewer__stage");
  stage.setAttribute("tabindex", "-1");
  stage.setAttribute("aria-label", PDF_ACTIONS.stageLabel);
  stage.hidden = true;

  const pager = doc.createElement("nav");
  pager.setAttribute("class", "wills-viewer__pager");
  pager.setAttribute("aria-label", PDF_ACTIONS.pagerLabel);

  const previousButton = doc.createElement("button");
  previousButton.setAttribute("type", "button");
  previousButton.setAttribute("class", "wills-viewer__page-btn");
  previousButton.setAttribute("aria-label", PDF_ACTIONS.previous);
  previousButton.textContent = "←";
  previousButton.addEventListener("click", () => callbacks.onPage?.(-1));

  const pageLabel = doc.createElement("span");
  pageLabel.setAttribute("class", "wills-viewer__page-label");
  pageLabel.setAttribute("role", "status");

  const nextButton = doc.createElement("button");
  nextButton.setAttribute("type", "button");
  nextButton.setAttribute("class", "wills-viewer__page-btn");
  nextButton.setAttribute("aria-label", PDF_ACTIONS.next);
  nextButton.textContent = "→";
  nextButton.addEventListener("click", () => callbacks.onPage?.(1));

  pager.appendChild(previousButton);
  pager.appendChild(pageLabel);
  pager.appendChild(nextButton);
  stage.appendChild(pager);

  body.appendChild(message);
  body.appendChild(actions);
  body.appendChild(stage);
  dialog.appendChild(bar);
  dialog.appendChild(body);
  overlay.appendChild(dialog);

  let openFlag = false;
  let invoker: HTMLElement | null = null;
  let desiredFocus: HTMLElement = dialog;

  function makeButton(label: string, onClick: () => void): HTMLElement {
    const button = doc.createElement("button");
    button.setAttribute("type", "button");
    button.textContent = label;
    button.addEventListener("click", onClick);
    return button;
  }

  function setPageInfo(page: number, total: number): void {
    pageLabel.textContent = PDF_ACTIONS.pageLabel(page, total);
    previousButton.disabled = page <= 1;
    nextButton.disabled = page >= total;
  }

  function onOverlayClick(event: Event): void {
    if (event.target === overlay) close();
  }

  function onDocumentKeydown(event: KeyboardEvent): void {
    if (openFlag && event.key === "Escape") {
      event.preventDefault();
      close();
    }
  }

  function onDialogKeydown(event: KeyboardEvent): void {
    if (openFlag && event.key === "Tab") {
      handleTabTrap(dialog, doc.activeElement, event);
    }
  }

  function setState(
    next: PanelStateKind,
    options: PanelSetStateOptions = {},
  ): void {
    message.textContent = PDF_COPY[next];
    actions.textContent = "";

    let primary: HTMLElement | null = null;
    if (next === "ready" && callbacks.onDownload) {
      actions.appendChild(
        makeButton(PDF_ACTIONS.download, () => callbacks.onDownload?.()),
      );
    }
    if (next === "unavailable") {
      primary = makeButton(PDF_ACTIONS.retry, () => callbacks.onRetry());
      actions.appendChild(primary);
    }
    if (next === "sign-in" || next === "session-expired") {
      const link = doc.createElement("a");
      link.setAttribute("href", options.signInUrl ?? "#");
      link.textContent = PDF_ACTIONS.signIn;
      actions.appendChild(link);
      primary = link;
    }

    stage.hidden = next !== "ready";
    if (
      typeof options.pageNumber === "number" &&
      typeof options.pageCount === "number"
    ) {
      setPageInfo(options.pageNumber, options.pageCount);
    }

    desiredFocus =
      next === "ready"
        ? stage
        : next === "loading" || next === "preparing"
          ? dialog
          : (primary ?? closeButton);

    if (openFlag) desiredFocus.focus();
  }

  function open(nextInvoker: Element | null): void {
    // Controls rendered by lane A are buttons/anchors; `HTMLElement` guarantees
    // the focus() needed for restoration on close.
    if (nextInvoker) invoker = nextInvoker as HTMLElement;
    const wasOpen = openFlag;
    openFlag = true;
    overlay.hidden = false;
    // A native modal <dialog> occupies the browser top layer. An overlay under
    // <body> can appear on screen but cannot take keyboard focus while the Will
    // detail dialog is open. Nest the viewer inside that dialog when present.
    const host = doc.querySelector?.("#wills-detail[open]") ?? doc.body;
    if (!overlay.parentNode) host.appendChild(overlay);
    if (!wasOpen) {
      doc.addEventListener("keydown", onDocumentKeydown);
      dialog.addEventListener("keydown", onDialogKeydown);
      overlay.addEventListener("click", onOverlayClick);
    }
    setState("loading");
  }

  function close(): void {
    if (!openFlag) return;
    openFlag = false;
    overlay.hidden = true;
    overlay.remove();
    doc.removeEventListener("keydown", onDocumentKeydown);
    dialog.removeEventListener("keydown", onDialogKeydown);
    overlay.removeEventListener("click", onOverlayClick);
    restoreFocus(invoker);
    invoker = null;
    callbacks.onClose();
  }

  return {
    open,
    setState,
    stage: () => stage,
    close,
    isOpen: () => openFlag,
  };
}
