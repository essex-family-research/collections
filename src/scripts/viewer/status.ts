/**
 * PDF endpoint failure classification (wills-access-ui, task 4.3).
 *
 * Pure mapping from HTTP status → distinct UI state using the frozen
 * `PDF_STATUS` codes. `phase` distinguishes the first request ("initial",
 * anonymous visitor → sign-in flow) from any later request ("later" — a later
 * range request denied because the session expired → session-expired offer).
 *
 * States never carry URLs, storage keys or exception text — see `messages.ts`
 * for the static copy rendered for each kind.
 */
import { PDF_STATUS } from "../../lib/wills/contracts.ts";

/** "initial": the very first request; "later": a request after a successful preflight/load. */
export type PdfPhase = "initial" | "later";

export type PdfFailureKind =
  | "sign-in"
  | "session-expired"
  | "forbidden"
  | "missing"
  | "unavailable";

export interface PdfFailureState {
  kind: PdfFailureKind;
  /** HTTP status when known (`PDF_STATUS` codes), `null` for network/unexpected failures. */
  status: number | null;
  /** A retry could succeed without signing in (temporary failure). */
  retryable: boolean;
  /** The sign-in return flow should be offered. */
  signIn: boolean;
}

function state(
  kind: PdfFailureKind,
  status: number | null,
  retryable: boolean,
  signIn: boolean,
): PdfFailureState {
  return { kind, status, retryable, signIn };
}

/**
 * Map an HTTP status to a distinct UI state.
 *
 * - 401 initial → `sign-in` (guest → open the platform sign-in flow)
 * - 401 later   → `session-expired` (later range request, offer sign-in)
 * - 403 → `forbidden`, 404 → `missing` (distinct, not retryable)
 * - 503 / 416 / anything else (incl. `null`, 0, network errors) →
 *   `unavailable` (retryable, never fabricated content)
 */
export function classifyPdfFailure(
  status: number | null | undefined,
  phase: PdfPhase,
): PdfFailureState {
  switch (status) {
    case PDF_STATUS.unauthorized:
      return phase === "later"
        ? state("session-expired", status, false, true)
        : state("sign-in", status, false, true);
    case PDF_STATUS.forbidden:
      return state("forbidden", status, false, false);
    case PDF_STATUS.notFound:
      return state("missing", status, false, false);
    case PDF_STATUS.unavailable:
      return state("unavailable", status, true, false);
    default:
      // 416, 429, 0, unknown statuses and network failures: retryable and
      // sign-in is never forced on a status we cannot interpret.
      return state(
        "unavailable",
        typeof status === "number" && status > 0 ? status : null,
        true,
        false,
      );
  }
}

/**
 * Recover the HTTP status from a PDF.js rejection without ever rendering the
 * exception message (PDF.js `ResponseException` embeds the request URL in its
 * message — `err.status` survives worker serialization; the message regex is
 * only a classification fallback).
 */
export function statusFromPdfJsError(error: unknown): number | null {
  if (typeof error === "object" && error !== null) {
    const status = (error as { status?: unknown }).status;
    if (typeof status === "number" && status > 0) return status;
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") {
      const match = /Unexpected server response \((\d{3})\)/.exec(message);
      if (match !== null) return Number(match[1]);
    }
  }
  return null;
}

/** PDF.js throws this when a render task is cancelled by closing/moving on. */
export function isRenderCancellation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { name?: unknown }).name === "RenderingCancelledException"
  );
}
