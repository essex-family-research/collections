/**
 * Same-origin requests to the platform PDF endpoint (tasks 4.1/4.3).
 *
 * Every URL is built by the frozen `pdfEndpointUrl(id, download)` contract —
 * this module never touches an R2 URL or storage key. `fetch` is injected so
 * unit tests run against mocks (the live endpoint is an external blocker).
 */
import {
  PDF_RESPONSE_HEADERS,
  pdfEndpointUrl,
} from "../../lib/wills/contracts.ts";

export interface PdfHttpResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  blob(): Promise<Blob>;
}

export type FetchLike = (
  url: string,
  init?: RequestInit,
) => Promise<PdfHttpResponse>;

export interface PdfRequestOptions {
  /** `false` → `download=0` (view), `true` → `download=1` (attachment). */
  download: boolean;
  method: "HEAD" | "GET";
}

/**
 * Result of a PDF endpoint request. `header`/`readBlob` are only meaningful
 * when `ok` is true; on failure they degrade to `null`/rejection.
 */
export interface PdfRequestResult {
  ok: boolean;
  /** `null` when the request failed at the network layer. */
  status: number | null;
  header(name: string): string | null;
  readBlob(): Promise<Blob>;
}

/**
 * Request the PDF endpoint with same-origin credentials (host-only session
 * cookies) and an explicit no-store cache policy (`Cache-Control` contract:
 * `private, no-store`).
 */
export async function requestPdf(
  fetchImpl: FetchLike,
  willId: string,
  options: PdfRequestOptions,
): Promise<PdfRequestResult> {
  try {
    const response = await fetchImpl(pdfEndpointUrl(willId, options.download), {
      method: options.method,
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: PDF_RESPONSE_HEADERS.contentType },
    });
    return {
      ok: response.ok,
      status: response.status,
      header: (name) => response.headers.get(name),
      readBlob: () => response.blob(),
    };
  } catch {
    return {
      ok: false,
      status: null,
      header: () => null,
      readBlob: () => Promise.reject(new Error("The document request failed.")),
    };
  }
}

/** HEAD preflight for View (status classification before loading PDF.js). */
export function preflightPdf(
  fetchImpl: FetchLike,
  willId: string,
): Promise<PdfRequestResult> {
  return requestPdf(fetchImpl, willId, { download: false, method: "HEAD" });
}

/** GET with attachment disposition for Download. */
export function requestDownload(
  fetchImpl: FetchLike,
  willId: string,
): Promise<PdfRequestResult> {
  return requestPdf(fetchImpl, willId, { download: true, method: "GET" });
}

/**
 * Safe attachment filename: platform `Content-Disposition` when present,
 * otherwise a sanitized opaque ID. Path components, quotes and control
 * characters are stripped; the result always ends in `.pdf`.
 */
export function filenameFromDisposition(
  header: string | null | undefined,
  willId: string,
): string {
  let candidate: string | null = null;

  if (typeof header === "string" && header.length > 0) {
    const extended = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
    if (extended !== null && extended[1]) {
      try {
        candidate = safeBasename(decodeURIComponent(extended[1]));
      } catch {
        candidate = null;
      }
    }
    if (candidate === null) {
      const quoted = /filename\s*=\s*"([^"]*)"/i.exec(header);
      const bare = quoted === null ? /filename\s*=\s*([^;]+)/i.exec(header) : null;
      const raw = quoted !== null ? quoted[1] : bare !== null ? bare[1] : null;
      if (raw) candidate = safeBasename(raw);
    }
  }

  const fallbackId = willId.replace(/[^A-Za-z0-9_-]/g, "");
  const base = candidate ?? `will-${fallbackId.length > 0 ? fallbackId : "document"}`;
  return /\.pdf$/i.test(base) ? base : `${base}.pdf`;
}

function safeBasename(raw: string): string | null {
  const segments = raw.split(/[\\/]/);
  const last = segments[segments.length - 1] ?? "";
  const cleaned = last.replace(/[\u0000-\u001f\u007f"]/g, "").trim();
  if (cleaned.length === 0 || cleaned === "." || cleaned === "..") return null;
  return cleaned.slice(0, 80);
}

export interface SaveBlobOptions {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  revokeAfterMs: number;
}

const DEFAULT_SAVE_OPTIONS: SaveBlobOptions = {
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => URL.revokeObjectURL(url),
  revokeAfterMs: 60_000,
};

/**
 * Trigger a client-side download of an in-memory blob. Uses only element
 * attributes (no inline styles, no navigation) so strict CSP stays intact.
 */
export function saveBlob(
  doc: Document,
  blob: Blob,
  filename: string,
  options: SaveBlobOptions = DEFAULT_SAVE_OPTIONS,
): void {
  const href = options.createObjectURL(blob);
  const anchor = doc.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.rel = "noopener";
  doc.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  const timer = setTimeout(() => options.revokeObjectURL(href), options.revokeAfterMs);
  // Node (unit tests): keep the pending timer from holding the process open.
  (timer as unknown as { unref?: () => void }).unref?.();
}
