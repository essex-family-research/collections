/**
 * Lazy PDF.js loader (task 4.1).
 *
 * This is the ONLY module that references `pdfjs-dist`. `index.ts` reaches it
 * through a dynamic import inside `controller.ts`, so neither the library nor
 * its worker asset is fetched on catalogue-only visits — activation of View or
 * Download triggers the first (and only) load, once per page (single-flight).
 *
 * Worker configuration: PDF.js 6 creates `new Worker(workerSrc, { type:
 * "module" })`. The `?url` import emits `pdf.worker.mjs` as a hashed asset and
 * yields a same-origin URL, which PDF.js uses verbatim (no blob: wrapper is
 * created for same-origin sources). See `docs/wills/pdf-viewer-config.md` for
 * the CSP requirements and preview verification steps.
 */
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import type { PdfjsModule } from "./controller.ts";

let shared: Promise<PdfjsModule> | null = null;

export function loadPdfJs(): Promise<PdfjsModule> {
  shared ??= (async () => {
    const pdfjs = await import("pdfjs-dist");
    // PDF.js ships a nonempty relative default (`./pdf.worker.mjs`), which
    // would resolve beside `/wills` and miss Astro's hashed asset. Always use
    // the emitted same-origin worker URL.
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    // Narrow structural view of the PDF.js API (typed against pdfjs-dist's
    // bundled declarations; see controller.ts Pdfjs* interfaces).
    return pdfjs as unknown as PdfjsModule;
  })().catch((error: unknown) => {
    // A failed load (e.g. CSP blocking the chunk) must not poison retries.
    shared = null;
    throw error;
  });
  return shared;
}
