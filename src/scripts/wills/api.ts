/**
 * Search/facets client for the public Wills catalogue (lane A, task 2.2).
 *
 * The page talks to `GET /collections/api/wills/search` and
 * `GET /collections/api/wills/facets`
 * (lane B) exclusively through this module, so integration can swap the
 * transport and unit tests can inject a mock `fetch` built from the contract
 * fixtures in `tests/fixtures/wills/contracts/*.json`.
 */

import {
  SEARCH_ENDPOINT,
  SEARCH_ID_PARAM,
  FACETS_ENDPOINT,
  SEARCH_DEFAULT_LIMIT,
  SEARCH_MAX_LIMIT,
  QUERY_MAX_CHARS,
  CENTURY_UNKNOWN,
  ERROR_STATUS,
  isSortKey,
  defaultSort,
} from "../../lib/wills/contracts.ts";
import type {
  PublicApiErrorCode,
  SearchResponse,
  FacetsResponse,
  SortKey,
} from "../../lib/wills/contracts.ts";

export interface SearchQuery {
  q?: string;
  parish?: string;
  archive?: string;
  century?: string;
  sort?: SortKey;
  cursor?: string;
  limit?: number;
}

export interface WillsApiError {
  status: number;
  code: PublicApiErrorCode;
  message: string;
  /** Seconds from a 429 Retry-After header, when present. */
  retryAfter: number | null;
}

export type ApiResult<T> =
  { ok: true; data: T } | { ok: false; error: WillsApiError };

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

const DEFAULT_MESSAGES: Record<PublicApiErrorCode, string> = {
  invalid_request: "Invalid search parameter.",
  rate_limited: "Too many requests.",
  service_unavailable: "Search is temporarily unavailable.",
};

/** Century filter values the API accepts: `unknown` or 1–99. */
export function isCenturyValue(value: string): boolean {
  if (value === CENTURY_UNKNOWN) return true;
  if (!/^\d{1,2}$/.test(value)) return false;
  const n = Number(value);
  return n >= 1 && n <= 99;
}

/** Build the query string for `GET /collections/api/wills/search`, honoring contract caps. */
export function buildSearchQuery(query: SearchQuery): URLSearchParams {
  const params = new URLSearchParams();
  const q = (query.q ?? "").trim().slice(0, QUERY_MAX_CHARS);
  if (q) params.set("q", q);
  for (const key of ["parish", "archive"] as const) {
    const value = (query[key] ?? "").trim();
    if (value) params.set(key, value);
  }
  const century = (query.century ?? "").trim();
  if (century && isCenturyValue(century)) params.set("century", century);
  const sort =
    query.sort !== undefined && isSortKey(query.sort)
      ? query.sort
      : defaultSort(q);
  params.set("sort", sort);
  const cursor = (query.cursor ?? "").trim();
  if (cursor && /^[A-Za-z0-9_-]+$/.test(cursor)) params.set("cursor", cursor);
  const rawLimit = query.limit ?? SEARCH_DEFAULT_LIMIT;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(
        SEARCH_MAX_LIMIT,
        Math.max(SEARCH_DEFAULT_LIMIT, Math.floor(rawLimit)),
      )
    : SEARCH_DEFAULT_LIMIT;
  params.set("limit", String(limit));
  return params;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function statusToCode(status: number): PublicApiErrorCode {
  const entry = Object.entries(ERROR_STATUS).find(
    ([, mapped]) => mapped === status,
  );
  return entry ? (entry[0] as PublicApiErrorCode) : "service_unavailable";
}

function isPublicErrorCode(value: unknown): value is PublicApiErrorCode {
  return typeof value === "string" && value in ERROR_STATUS;
}

function isErrorEnvelope(
  body: unknown,
): body is { error: { code: unknown; message: unknown } } {
  if (typeof body !== "object" || body === null) return false;
  const error = (body as { error?: unknown }).error;
  if (typeof error !== "object" || error === null) return false;
  return "code" in error;
}

function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

async function errorFromResponse(response: Response): Promise<WillsApiError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Non-JSON error body; fall back to status mapping below.
  }
  const envelope = isErrorEnvelope(body) ? body.error : null;
  const code: PublicApiErrorCode =
    envelope && isPublicErrorCode(envelope.code)
      ? envelope.code
      : statusToCode(response.status);
  const message =
    envelope && typeof envelope.message === "string" && envelope.message.trim()
      ? envelope.message.trim()
      : DEFAULT_MESSAGES[code];
  return {
    status: response.status,
    code,
    message,
    retryAfter: parseRetryAfter(response.headers.get("Retry-After")),
  };
}

function unavailable(): WillsApiError {
  return {
    status: 503,
    code: "service_unavailable",
    message: DEFAULT_MESSAGES.service_unavailable,
    retryAfter: null,
  };
}

function invalidResponse(): WillsApiError {
  return {
    status: 503,
    code: "service_unavailable",
    message: DEFAULT_MESSAGES.service_unavailable,
    retryAfter: null,
  };
}

function isSearchResponse(body: unknown): body is SearchResponse {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Partial<SearchResponse>;
  return (
    Array.isArray(b.items) &&
    typeof b.total === "number" &&
    (b.nextCursor === null || typeof b.nextCursor === "string")
  );
}

function isFacetsResponse(body: unknown): body is FacetsResponse {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Partial<FacetsResponse>;
  return (["parish", "archive", "century"] as const).every(
    (key) =>
      Array.isArray(b[key]) &&
      b[key]!.every((v) => typeof v?.value === "string"),
  );
}

async function requestJson<T>(
  url: string,
  isValid: (body: unknown) => body is T,
  fetchImpl: FetchLike,
): Promise<ApiResult<T>> {
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok)
      return { ok: false, error: await errorFromResponse(response) };
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      return { ok: false, error: invalidResponse() };
    }
    if (!isValid(body)) return { ok: false, error: invalidResponse() };
    return { ok: true, data: body };
  } catch (error) {
    if (isAbortError(error)) throw error;
    return { ok: false, error: unavailable() };
  }
}

/** `GET /collections/api/wills/search` — never throws except on caller abort. */
export async function searchWills(
  query: SearchQuery,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<ApiResult<SearchResponse>> {
  const url = `${SEARCH_ENDPOINT}?${buildSearchQuery(query).toString()}`;
  return requestJson<SearchResponse>(url, isSearchResponse, fetchImpl);
}

/** Resolve one published Will by opaque ID for a shareable detail link. */
export async function lookupWill(
  id: string,
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<ApiResult<SearchResponse>> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: "invalid_request",
        message: "Invalid Will identifier.",
        retryAfter: null,
      },
    };
  }
  const params = new URLSearchParams({ [SEARCH_ID_PARAM]: id });
  return requestJson<SearchResponse>(
    `${SEARCH_ENDPOINT}?${params.toString()}`,
    isSearchResponse,
    fetchImpl,
  );
}

/** `GET /collections/api/wills/facets` — never throws except on caller abort. */
export async function fetchFacets(
  fetchImpl: FetchLike = globalThis.fetch,
): Promise<ApiResult<FacetsResponse>> {
  return requestJson<FacetsResponse>(
    FACETS_ENDPOINT,
    isFacetsResponse,
    fetchImpl,
  );
}
