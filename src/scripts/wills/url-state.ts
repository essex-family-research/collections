/**
 * `/wills` URL state (lane A, task 2.3).
 *
 * Parses and serializes the shareable query string defined by
 * `WILLS_URL_PARAMS` in the frozen contract:
 *   /wills?q=…&parish=…&archive=…&century=…&sort=…&cursor=…&will=…&action=…
 *
 * Malformed values are dropped (never forwarded to the API) and the page
 * replaces the address bar with the canonical form on load, so deep links
 * with junk parameters degrade gracefully instead of 400-ing.
 */

import {
  WILLS_URL_PARAMS as P,
  QUERY_MAX_CHARS,
  isSortKey,
  defaultSort,
} from "../../lib/wills/contracts.ts";
import type { SortKey, WillAction } from "../../lib/wills/contracts.ts";

export interface UrlState {
  q: string;
  /** "" = no filter. */
  parish: string;
  archive: string;
  /** "", a 1–99 century, or "unknown" (CENTURY_UNKNOWN). */
  century: string;
  sort: SortKey;
  /** "" = first page. */
  cursor: string;
  will: string | null;
  action: WillAction | null;
}

export function sanitizeQ(value: string | null): string {
  if (!value) return "";
  return value.trim().slice(0, QUERY_MAX_CHARS);
}

export function sanitizeFilter(value: string | null): string {
  if (!value) return "";
  return value.trim().slice(0, 200);
}

export function sanitizeCentury(value: string | null): string {
  if (!value) return "";
  if (value === "unknown") return "unknown";
  if (!/^\d{1,2}$/.test(value)) return "";
  const n = Number(value);
  return n >= 1 && n <= 99 ? String(n) : "";
}

export function sanitizeCursor(value: string | null): string {
  if (!value) return "";
  return /^[A-Za-z0-9_-]{1,2048}$/.test(value) ? value : "";
}

export function sanitizeWill(value: string | null): string | null {
  if (!value) return null;
  return /^[A-Za-z0-9_-]{1,128}$/.test(value) ? value : null;
}

export function sanitizeAction(value: string | null): WillAction | null {
  return value === "view" || value === "download" ? value : null;
}

export function parseUrlState(input: string | URLSearchParams): UrlState {
  const params =
    typeof input === "string"
      ? new URLSearchParams(input.startsWith("?") ? input.slice(1) : input)
      : input;

  const q = sanitizeQ(params.get(P.query));
  const rawSort = params.get(P.sort);
  let sort: SortKey = rawSort !== null && isSortKey(rawSort) ? rawSort : defaultSort(q);
  // Relevance ordering is only meaningful for a nonempty query (design.md).
  if (q === "" && sort === "relevance") sort = defaultSort(q);

  const will = sanitizeWill(params.get(P.will));
  const action = will ? sanitizeAction(params.get(P.action)) : null;

  return {
    q,
    parish: sanitizeFilter(params.get(P.parish)),
    archive: sanitizeFilter(params.get(P.archive)),
    century: sanitizeCentury(params.get(P.century)),
    sort,
    cursor: sanitizeCursor(params.get(P.cursor)),
    will,
    action,
  };
}

/** Canonical query string for a state: `?a=b&c=d`, or "" when all default. */
export function serializeUrlState(state: UrlState): string {
  const params = new URLSearchParams();
  if (state.q) params.set(P.query, state.q);
  if (state.parish) params.set(P.parish, state.parish);
  if (state.archive) params.set(P.archive, state.archive);
  if (state.century) params.set(P.century, state.century);
  if (state.sort !== defaultSort(state.q)) params.set(P.sort, state.sort);
  if (state.cursor) params.set(P.cursor, state.cursor);
  if (state.will) {
    params.set(P.will, state.will);
    if (state.action) params.set(P.action, state.action);
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

/** True when the catalogue portion (query/filters/sort/page) differs. */
export function catalogueEquals(a: UrlState, b: UrlState): boolean {
  return (
    a.q === b.q &&
    a.parish === b.parish &&
    a.archive === b.archive &&
    a.century === b.century &&
    a.sort === b.sort &&
    a.cursor === b.cursor
  );
}

/** True when any query/filter is active (drives "Clear filters"). */
export function hasActiveFilters(state: UrlState): boolean {
  return state.q !== "" || state.parish !== "" || state.archive !== "" || state.century !== "";
}
