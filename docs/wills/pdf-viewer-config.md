# Wills PDF viewer configuration

The client imports `src/scripts/viewer/index.ts` with the Wills page. Its PDF.js module and worker are loaded only after a visitor activates View. `pdfjs-loader.ts` assigns Astro's emitted, hashed `pdf.worker.mjs?url` asset to `GlobalWorkerOptions.workerSrc`; PDF.js 6.5.438 otherwise defaults to a relative `./pdf.worker.mjs` URL, which is unsuitable for the `/wills` route. The viewer makes its document requests to the same-origin `/api/wills/{id}/pdf?download=0`; Download uses `download=1` and an attachment response. The client never receives an R2 object URL.

## Browser policy

The final serving hostname needs a Content Security Policy that permits:

- `script-src 'self'` for Astro's module chunks, including the lazy PDF.js chunk.
- `worker-src 'self'` for the emitted PDF.js module worker. If a browser falls back to `child-src`, allow `'self'` there too. No external worker or `blob:` worker is intended.
- `connect-src 'self'` for the public catalogue endpoints and protected PDF endpoint, including later PDF.js range requests.
- `style-src 'self'` for `panel.css`, which Astro emits as an asset. The viewer does not add inline styles.
- `img-src 'self' data:` if the PDF.js canvas path requires a data image in a future document; current viewer rendering uses canvas directly.

Confirm the actual response headers in the platform routing preview. The collections repository currently does not set a CSP for `/wills`, so a successful local preview alone does not prove the final hostname policy. Run `npm run build`, then `npm run test:e2e -- --grep @wills-viewer`. The viewer test stubs the platform endpoint and checks that the PDF.js chunk is absent before activation, the PDF request stays on the page origin, rendering succeeds, focus returns after Escape, and reduced-motion styles apply. Repeat in the platform preview with the real CSP, a member session, and a PDF requiring multiple ranges. Record browser console errors and verify no blocked worker, script, or connect request.

## External contract and current blocker

Collections itself owns `/api/wills/{id}/pdf` in the pilot (`src/lib/wills/server/document.ts`): identity verification on every request (including range requests), private R2 access through the `ARCHIVES` binding, `HEAD`, range responses, and `private, no-store` headers, all behind the fail-closed `WILLS_CATALOGUE_ENABLED` flag. The platform's remaining companion work is signing `x-essex-identity`/`x-essex-signature` per `docs/wills-identity-contract.md`; until that exists, collections tests mock the signed identity headers. A 401 on the initial request routes to sign-in; a later 401 shows session expiry and offers sign-in. 403, 404, and 503 have distinct static messages. Error bodies and PDF.js exception text are never rendered.

`src/lib/wills/contracts.ts` provisionally defines `/sign-in?returnTo=...`. The platform's current `src/app.ts` on `main` serves `/wall/login`, and its successful POST redirects to `/wall/profile` or `/community` without reading a Wills return target (inspected 2026-12-29). The platform companion change must define and implement a safe same-origin return flow, then the integrator must update the frozen collections contract and e2e expectation together. Do not claim the member flow is integrated until that contract is verified on the platform preview.
