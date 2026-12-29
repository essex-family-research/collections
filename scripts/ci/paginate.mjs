/**
 * Fail-closed bounded pagination for GitHub list endpoints.
 *
 * Review evidence (and any other decision input) read from a single API page
 * is incomplete evidence: a dismissal or changes-requested review on page 2
 * could revoke an approval seen on page 1. Every decision-making list fetch
 * therefore reads ALL pages, with a hard cap so a pathological endpoint can
 * never unboundedly loop — hitting the cap is an error, never a silent
 * truncation (callers fail closed).
 *
 * `collectPages(getPage)` is pure with respect to HTTP: it only knows how to
 * walk pages, so unit tests can exercise it without any network.
 *
 * Contract:
 *   - `getPage(page)` is called with 1-based page numbers and must resolve to
 *     an array; a non-array payload throws (fail closed).
 *   - A batch shorter than `perPage` means the last page: collection ends.
 *   - If `maxPages` full pages are collected, there MAY be more data than the
 *     cap allows — that throws (`cap exceeded`) rather than returning a
 *     possibly-truncated list.
 */

/** Items requested per page (GitHub's maximum). */
export const PER_PAGE = 100;

/** Maximum pages fetched before failing closed. */
export const MAX_PAGES = 10;

/** Maximum items accepted (10 pages × 100); the cap is exclusive-fail: a full
 * last page at the cap throws because more data may exist beyond it. */
export const MAX_PAGE_ITEMS = PER_PAGE * MAX_PAGES;

/**
 * Collect every page of a list endpoint with a fail-closed cap.
 * @param {(page: number) => Promise<unknown[]>} getPage 1-based page fetcher
 * @param {{perPage?: number, maxPages?: number}} [bounds]
 * @returns {Promise<unknown[]>} all items across all pages
 */
export async function collectPages(getPage, bounds = {}) {
  const perPage = bounds.perPage ?? PER_PAGE;
  const maxPages = bounds.maxPages ?? MAX_PAGES;
  if (typeof getPage !== "function") {
    throw new Error("collectPages requires a getPage(page) function");
  }
  if (!Number.isInteger(perPage) || perPage < 1) {
    throw new Error(`collectPages perPage must be a positive integer: ${perPage}`);
  }
  if (!Number.isInteger(maxPages) || maxPages < 1) {
    throw new Error(`collectPages maxPages must be a positive integer: ${maxPages}`);
  }

  const items = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await getPage(page);
    if (!Array.isArray(batch)) {
      throw new Error(
        `page ${page} returned a non-array payload — cannot trust paginated evidence (fail closed)`,
      );
    }
    items.push(...batch);
    if (batch.length < perPage) return items; // short page = last page
  }
  // Every allowed page was full: more data may exist beyond the cap, and a
  // truncated list is unverifiable evidence — fail closed.
  throw new Error(
    `pagination cap exceeded: page ${maxPages} was still full (>=${maxPages * perPage} items) — refusing to use possibly-truncated evidence (fail closed)`,
  );
}
