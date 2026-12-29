/**
 * Static user-facing copy for the PDF viewer (tasks 4.3/4.4).
 *
 * Every string is a constant. Nothing here interpolates URLs, storage keys,
 * exception text or any other private detail — `tests/unit/wills-viewer-status.test.mjs`
 * asserts that (no scheme, no endpoint path, no key/storage tokens).
 */
import type { PdfFailureKind } from "./status.ts";

export type PanelStateKind =
  "loading" | "ready" | "preparing" | "saved" | PdfFailureKind;

export const PDF_COPY: Readonly<Record<PanelStateKind, string>> = Object.freeze(
  {
    loading: "Loading the original document…",
    ready: "Displaying the original document.",
    preparing: "Preparing your download…",
    saved: "Your download has started.",
    "sign-in": "Sign in to view or download this document.",
    "session-expired":
      "Your session has ended. Sign in again to continue with this document.",
    forbidden: "Your account does not have access to this document.",
    missing: "This document is not available.",
    unavailable:
      "The document service is temporarily unavailable. Please try again.",
  },
);

export const PDF_ACTIONS = Object.freeze({
  title: "Document viewer",
  close: "Close document viewer",
  retry: "Try again",
  signIn: "Sign in to continue",
  download: "Download this document",
  previous: "Previous page",
  next: "Next page",
  pagerLabel: "Document pages",
  stageLabel: "Document content",
  canvasLabel: (page: number) => `Original document, page ${page}`,
  pageLabel: (page: number, total: number) => `Page ${page} of ${total}`,
});
