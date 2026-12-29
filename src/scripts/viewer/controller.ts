/**
 * Viewer controller (tasks 4.1–4.4): wires activation → preflight → lazy
 * PDF.js load → distinct states → sign-in return, with every external effect
 * injectable so unit tests run fully mocked (the platform endpoint does not
 * exist yet — external blocker).
 *
 * PDF.js is never imported statically: the default loader dynamically imports
 * `./pdfjs-loader.ts`, which in turn statically pulls `pdfjs-dist`, so the
 * library and its worker asset stay out of catalogue-only page visits.
 */
import {
  WILLS_PAGE_PATH,
  pdfEndpointUrl,
  signInUrl,
  type WillAction,
} from "../../lib/wills/contracts.ts";
import {
  filenameFromDisposition,
  preflightPdf,
  requestDownload,
  saveBlob,
  type FetchLike,
} from "./fetcher.ts";
import { createViewerPanel, type ViewerPanel } from "./panel.ts";
import { PDF_ACTIONS } from "./messages.ts";
import { buildWillReturnPath } from "./sign-in.ts";
import {
  classifyPdfFailure,
  isRenderCancellation,
  statusFromPdfJsError,
  type PdfFailureState,
  type PdfPhase,
} from "./status.ts";

// --- Narrow structural view of PDF.js (see pdfjs-loader.ts) -----------------

export interface PdfjsViewport {
  width: number;
  height: number;
}

export interface PdfjsRenderTask {
  promise: Promise<void>;
  cancel?(): void;
}

export interface PdfjsPage {
  getViewport(params: { scale: number }): PdfjsViewport;
  render(params: {
    canvas: HTMLCanvasElement;
    viewport: PdfjsViewport;
  }): PdfjsRenderTask;
}

export interface PdfjsDocument {
  readonly numPages: number;
  getPage(pageNumber: number): Promise<PdfjsPage>;
  destroy?(): Promise<void> | void;
}

export interface PdfjsLoadingTask {
  readonly promise: Promise<PdfjsDocument>;
  destroy?(): Promise<void> | void;
}

export interface PdfjsModule {
  getDocument(params: { url: string }): PdfjsLoadingTask;
}

// --- Environment ------------------------------------------------------------

export interface ViewerEnv {
  fetchImpl: FetchLike;
  loadPdfJs(): Promise<PdfjsModule>;
  /** Current catalogue target (`pathname + search`) for the sign-in return. */
  currentTarget(): string;
  assign(url: string): void;
  doc(): Document;
  createPanel(
    doc: Document,
    callbacks: Parameters<typeof createViewerPanel>[1],
  ): ViewerPanel;
  saveBlob(doc: Document, blob: Blob, filename: string): void;
}

export interface ViewerActivation {
  willId: string;
  action: WillAction;
  invoker?: Element | null;
}

export interface ViewerController {
  activate(activation: ViewerActivation): Promise<void>;
}

const defaultEnv: ViewerEnv = {
  fetchImpl: (url, init) => fetch(url, init),
  loadPdfJs: () =>
    import("./pdfjs-loader.ts").then((module) => module.loadPdfJs()),
  currentTarget: () =>
    `${globalThis.location?.pathname ?? ""}${globalThis.location?.search ?? ""}`,
  assign: (url) => globalThis.location.assign(url),
  doc: () => globalThis.document,
  createPanel: (doc, callbacks) => createViewerPanel(doc, callbacks),
  saveBlob: (doc, blob, filename) => saveBlob(doc, blob, filename),
};

const HEAD_UNSUPPORTED = [405, 501];

export function createWillViewerController(
  overrides: Partial<ViewerEnv> = {},
): ViewerController {
  const env: ViewerEnv = { ...defaultEnv, ...overrides };

  let panel: ViewerPanel | null = null;
  let lastActivation: ViewerActivation | null = null;
  let invoker: Element | null = null;
  /** Bumped on every activation and on panel close; in-flight flows compare against it. */
  let session = 0;
  let teardown: (() => void) | null = null;
  let signInTarget = "";
  let currentDoc: PdfjsDocument | null = null;
  let currentRender: PdfjsRenderTask | null = null;
  let currentPage = 1;
  let renderQueue: Promise<void> = Promise.resolve();

  function teardownPdf(): void {
    if (teardown === null) return;
    try {
      teardown();
    } catch {
      // Cleanup must never surface to the user.
    }
    teardown = null;
    currentDoc = null;
    currentRender = null;
  }

  function ensurePanel(): ViewerPanel {
    panel ??= env.createPanel(env.doc(), {
      onRetry: () => {
        const activation = lastActivation;
        if (activation) void controller.activate(activation);
      },
      onClose: () => {
        teardownPdf();
        session += 1;
      },
      onDownload: () => {
        const activation = lastActivation;
        if (activation && activation.action !== "download") {
          void controller.activate({ ...activation, action: "download" });
        }
      },
      onPage: (delta) => {
        void goToPage(delta);
      },
    });
    return panel;
  }

  /** Open the panel when needed, then render a failure state (or route to sign-in). */
  function showFailure(state: PdfFailureState, fresh: () => boolean): void {
    if (!fresh()) return;
    if (state.kind === "sign-in") {
      env.assign(signInTarget);
      return;
    }
    const target = ensurePanel();
    if (!target.isOpen()) target.open(invoker);
    target.setState(state.kind, {
      signInUrl: state.signIn ? signInTarget : null,
    });
  }

  function setBusy(busy: boolean): void {
    const target = invoker as
      (Element & { removeAttribute(name: string): void }) | null;
    if (!target || typeof target.setAttribute !== "function") return;
    if (busy) {
      target.setAttribute("aria-busy", "true");
    } else if (typeof target.removeAttribute === "function") {
      target.removeAttribute("aria-busy");
    }
  }

  async function renderPage(
    target: ViewerPanel,
    doc: PdfjsDocument,
    pageNumber: number,
  ): Promise<void> {
    const stage = target.stage();
    const page = await doc.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const available = stage.clientWidth || 640;
    const deviceScale = Math.min(globalThis.devicePixelRatio || 1, 2);
    const cssScale = Math.max(
      0.1,
      Math.min(4, (available * 0.98) / base.width),
    );
    const viewport = page.getViewport({ scale: cssScale * deviceScale });

    let canvas = stage.querySelector("canvas") as HTMLCanvasElement | null;
    if (canvas === null) {
      canvas = env.doc().createElement("canvas");
      canvas.setAttribute("class", "wills-viewer__canvas");
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", PDF_ACTIONS.canvasLabel(pageNumber));
      // `insertBefore` rather than `prepend`: the Cloudflare worker types
      // augment the global `Element` with HTMLRewriter's `prepend(content)`
      // signature, shadowing `ParentNode.prepend` for canvas arguments.
      stage.insertBefore(canvas, stage.firstChild);
    } else {
      canvas.setAttribute("aria-label", PDF_ACTIONS.canvasLabel(pageNumber));
    }
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    const context = canvas.getContext("2d");
    if (context === null) throw new Error("canvas-unavailable");

    const task = page.render({ canvas, viewport });
    currentRender = task;
    try {
      await task.promise;
    } finally {
      if (currentRender === task) currentRender = null;
    }
  }

  function enqueueRender(run: () => Promise<void>): Promise<void> {
    const next = renderQueue.then(run, run);
    renderQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function goToPage(delta: number): Promise<void> {
    const activation = lastActivation;
    const doc = currentDoc;
    const target = panel;
    if (
      !activation ||
      activation.action !== "view" ||
      doc === null ||
      target === null
    )
      return;
    const next = Math.max(1, Math.min(doc.numPages, currentPage + delta));
    if (next === currentPage) return;
    const mine = session;

    await enqueueRender(async () => {
      if (mine !== session || currentDoc === null) return;
      const inFlight = currentRender;
      currentRender = null;
      if (inFlight) {
        try {
          inFlight.cancel?.();
        } catch {
          // Ignore: cancellation is expected when moving between pages.
        }
        inFlight.promise.catch(() => undefined);
      }
      try {
        await renderPage(target, doc, next);
      } catch (error) {
        if (mine !== session || isRenderCancellation(error)) return;
        showFailure(
          classifyPdfFailure(statusFromPdfJsError(error), "later"),
          () => mine === session,
        );
        return;
      }
      if (mine !== session) return;
      currentPage = next;
      target.setState("ready", { pageNumber: next, pageCount: doc.numPages });
    });
  }

  async function activate(activation: ViewerActivation): Promise<void> {
    const willId =
      typeof activation?.willId === "string" ? activation.willId : "";
    const action = activation?.action;
    if (willId.length === 0 || (action !== "view" && action !== "download"))
      return;

    lastActivation = { willId, action, invoker: activation.invoker ?? null };
    const mine = ++session;
    const fresh = () => mine === session;

    teardownPdf();
    invoker = activation.invoker ?? null;
    currentPage = 1;

    const returnPath = buildWillReturnPath(env.currentTarget(), willId, action);
    signInTarget = signInUrl(returnPath ?? WILLS_PAGE_PATH);

    setBusy(true);
    let phase: PdfPhase = "initial";
    try {
      if (action === "download") {
        const result = await requestDownload(env.fetchImpl, willId);
        if (!fresh()) return;
        if (!result.ok) {
          showFailure(classifyPdfFailure(result.status, "initial"), fresh);
          return;
        }
        const target = ensurePanel();
        if (!target.isOpen()) target.open(invoker);
        target.setState("preparing");
        const blob = await result.readBlob();
        const filename = filenameFromDisposition(
          result.header("Content-Disposition"),
          willId,
        );
        env.saveBlob(env.doc(), blob, filename);
        if (!fresh()) return;
        target.setState("saved");
        return;
      }

      // --- View ------------------------------------------------------------
      const head = await preflightPdf(env.fetchImpl, willId);
      if (!fresh()) return;
      // Contract drift guard: HEAD is part of the platform contract, but a
      // gateway answering 405/501 should not lock members out of View.
      const headUnsupported = HEAD_UNSUPPORTED.includes(head.status ?? -1);
      if (!head.ok && !headUnsupported) {
        showFailure(classifyPdfFailure(head.status, "initial"), fresh);
        return;
      }
      phase = "later";

      const target = ensurePanel();
      if (!target.isOpen()) target.open(invoker);
      target.setState("loading");

      const pdfjs = await env.loadPdfJs();
      const task = pdfjs.getDocument({ url: pdfEndpointUrl(willId, false) });
      let doc: PdfjsDocument;
      try {
        doc = await task.promise;
      } catch (error) {
        if (!fresh() || isRenderCancellation(error)) return;
        showFailure(
          classifyPdfFailure(statusFromPdfJsError(error), phase),
          fresh,
        );
        return;
      }
      if (!fresh()) {
        void task.destroy?.();
        return;
      }
      currentDoc = doc;
      teardown = () => {
        try {
          currentRender?.cancel?.();
        } catch {
          // Ignore cancellation races during teardown.
        }
        void task.destroy?.();
      };

      await renderPage(target, doc, 1);
      if (!fresh()) return;
      target.setState("ready", { pageNumber: 1, pageCount: doc.numPages });
    } catch (error) {
      if (!fresh() || isRenderCancellation(error)) return;
      showFailure(
        classifyPdfFailure(statusFromPdfJsError(error), phase),
        fresh,
      );
    } finally {
      if (fresh()) setBusy(false);
    }
  }

  const controller: ViewerController = { activate };
  return controller;
}
