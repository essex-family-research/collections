/**
 * Frozen public contracts for OpenSpec change `build-wills-library` (task 1.2).
 *
 * Integrator-owned. Lanes A/B/C consume these types and constants; they must
 * not edit this file. Contract changes go back through the integrator so the
 * proposal/design/spec deltas stay truthful.
 *
 * Sources: openspec/changes/build-wills-library/design.md,
 * specs/wills-catalogue/spec.md, specs/wills-access-ui/spec.md.
 */

// --- Routes -----------------------------------------------------------------

export const WILLS_PAGE_PATH = "/wills";
// Browser same-domain namespace (same-domain-collections-namespace): the
// page only ever calls /collections/api/* so www routing never collides
// with static-page's root-level API namespace; the legacy API routes stay
// untouched for service bindings, platform callers and CI health.
export const SEARCH_ENDPOINT = "/collections/api/wills/search";
/** Published-only exact detail lookup uses the existing search ingress route. */
export const SEARCH_ID_PARAM = "id";
export const FACETS_ENDPOINT = "/collections/api/wills/facets";
/** Collections-owned in the pilot (see docs/wills-identity-contract.md); platform signs the identity headers. */
export const PDF_ENDPOINT_PATH = "/collections/api/wills/{id}/pdf";

// --- Bounded search input (design: Public API contract) ---------------------

export const SEARCH_DEFAULT_LIMIT = 24;
export const SEARCH_MAX_LIMIT = 48;
/** Trimmed Unicode `q` length cap, characters (not bytes). */
export const QUERY_MAX_CHARS = 120;
/** Shared cache TTL ceilings, seconds. */
export const SEARCH_CACHE_SECONDS = 60;
export const FACETS_CACHE_SECONDS = 300;

export const SORT_KEYS = [
  "relevance",
  "surname-az",
  "surname-za",
  "year-asc",
  "year-desc",
] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export function isSortKey(value: string): value is SortKey {
  return (SORT_KEYS as readonly string[]).includes(value);
}

/** Default: relevance for a nonempty query, surname-az otherwise. */
export function defaultSort(q: string): SortKey {
  return q.trim().length > 0 ? "relevance" : "surname-az";
}

/** Facet/filter value for unknown/null year; never matches a numbered century. */
export const CENTURY_UNKNOWN = "unknown";

// --- Error envelope ---------------------------------------------------------

export type PublicApiErrorCode =
  | "invalid_request"
  | "rate_limited"
  | "service_unavailable";

export interface PublicApiError {
  error: {
    code: PublicApiErrorCode;
    message: string;
  };
}

export const ERROR_STATUS: Record<PublicApiErrorCode, 400 | 429 | 503> = {
  invalid_request: 400,
  rate_limited: 429,
  service_unavailable: 503,
};

// --- Search / facets responses ---------------------------------------------

/**
 * Approved public metadata only: never an R2 key, PDF URL, member data, or
 * any private field. `state` is intentionally absent — every returned row is
 * `published` (drafts are excluded from items, totals, and facet counts).
 */
export interface PublicWill {
  id: string;
  surname: string;
  firstName: string | null;
  year: number | null;
  century: number | null;
  parish: string | null;
  occupation: string | null;
  county: string | null;
  archive: string | null;
  reference: string | null;
  hasPdf: boolean;
}

export interface SearchResponse {
  items: PublicWill[];
  /** Opaque base64url keyset cursor; null when the last page is reached. */
  nextCursor: string | null;
  /** Published matches only. */
  total: number;
}

export interface FacetValue {
  value: string;
  count: number;
}

export interface FacetsResponse {
  parish: FacetValue[];
  archive: FacetValue[];
  /** Includes a CENTURY_UNKNOWN bucket for null years. */
  century: FacetValue[];
}

// --- URL state for /wills ---------------------------------------------------

export const WILLS_URL_PARAMS = {
  query: "q",
  parish: "parish",
  archive: "archive",
  century: "century",
  sort: "sort",
  cursor: "cursor",
  will: "will",
  action: "action",
} as const;

export type WillAction = "view" | "download";

// --- Sign-in return (wills-access-ui) ---------------------------------------

/** Provisional until the platform companion change confirms the sign-in URL. */
export const SIGN_IN_PATH = "/sign-in";
export const SIGN_IN_RETURN_PARAM = "returnTo";

/**
 * Allowlist: only same-origin `/wills` paths survive. Rejects external
 * origins, protocol-relative URLs, unsupported paths, and anything that is
 * not already a path string.
 */
export function safeReturnPath(target: string): string | null {
  if (typeof target !== "string" || target.length === 0) return null;
  if (!target.startsWith("/") || target.startsWith("//")) return null;
  const ok =
    target === WILLS_PAGE_PATH ||
    target.startsWith(`${WILLS_PAGE_PATH}?`) ||
    target.startsWith(`${WILLS_PAGE_PATH}#`);
  if (!ok) return null;
  return target;
}

export function signInUrl(returnPath: string): string {
  const safe = safeReturnPath(returnPath) ?? WILLS_PAGE_PATH;
  return `${SIGN_IN_PATH}?${SIGN_IN_RETURN_PARAM}=${encodeURIComponent(safe)}`;
}

// --- PDF endpoint contract (collections-owned in the pilot; see design.md) --

export function pdfEndpointUrl(id: string, download: boolean): string {
  return `/collections/api/wills/${encodeURIComponent(id)}/pdf?download=${download ? 1 : 0}`;
}

export const PDF_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  notFound: 404,
  rangeNotSatisfiable: 416,
  unavailable: 503,
} as const;

export const PDF_RESPONSE_HEADERS = {
  acceptRanges: "bytes",
  contentType: "application/pdf",
  cacheControl: "private, no-store",
  nosniff: "nosniff",
} as const;

// --- Helpers ----------------------------------------------------------------

/** Century rule from design.md: `(year-1)/100+1` for positive years, else null. */
export function centuryOf(year: number | null): number | null {
  if (year === null || !Number.isInteger(year) || year <= 0) return null;
  return Math.floor((year - 1) / 100) + 1;
}

// --- DOM handoff between lane A (renderer) and lane C (viewer behavior) ------

export const VIEWER_ATTR = {
  action: "data-wills-action",
  willId: "data-will-id",
  hasPdf: "data-has-pdf",
  bound: "data-wills-viewer-bound",
} as const;
