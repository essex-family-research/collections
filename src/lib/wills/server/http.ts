import {
  FACETS_CACHE_SECONDS,
  SEARCH_CACHE_SECONDS,
  type PublicApiErrorCode,
} from "../contracts.ts";

const buckets = new Map<string, { count: number; reset: number }>();
/** Best-effort isolate guard. A distributed Cloudflare edge limit is required before release. */
/** Member metadata endpoints stay rate limited before any DB access. */
export function allowRequest(ip: string, now = Date.now()): boolean {
  if (buckets.size > 10000)
    for (const [key, value] of buckets)
      if (value.reset <= now) buckets.delete(key);
  if (buckets.size >= 10000 && !buckets.has(ip)) return false;
  const old = buckets.get(ip);
  if (!old || old.reset <= now) {
    buckets.set(ip, { count: 1, reset: now + 60_000 });
    return true;
  }
  if (old.count >= 60) return false;
  old.count++;
  return true;
}
/**
 * Member-only success responses are never shared: every caller is behind
 * `requireMember`, so the body is per-member private data.
 * `seconds` is retained for call-site stability (contract TTL ceilings) but
 * no longer produces a shared cache header.
 */
export function json(value: unknown, seconds?: number): Response {
  void seconds;
  return new Response(JSON.stringify(value), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
export function error(code: PublicApiErrorCode): Response {
  const status =
    code === "invalid_request" ? 400 : code === "rate_limited" ? 429 : 503;
  const message =
    code === "invalid_request"
      ? "Invalid search parameter."
      : code === "rate_limited"
        ? "Too many requests. Please try again shortly."
        : "Search is temporarily unavailable.";
  return new Response(JSON.stringify({ error: { code, message } }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(status === 429 ? { "Retry-After": "60" } : {}),
    },
  });
}
export const SEARCH_TTL = SEARCH_CACHE_SECONDS;
export const FACETS_TTL = FACETS_CACHE_SECONDS;
export function requestEnv(locals: unknown): Record<string, string> {
  try {
    return ((locals as { runtime?: { env?: Record<string, string> } }).runtime
      ?.env ?? {}) as Record<string, string>;
  } catch {
    return {};
  }
}
/** Full runtime env including non-string bindings (e.g. the `ARCHIVES` R2 bucket). */
export function runtimeEnv(locals: unknown): Record<string, unknown> {
  try {
    return ((locals as { runtime?: { env?: Record<string, unknown> } }).runtime
      ?.env ?? {}) as Record<string, unknown>;
  } catch {
    return {};
  }
}
/**
 * Keep the catalogue endpoints closed until member-only auth, distributed
 * edge limits, and release checks are verified. Only the exact string
 * `"true"` enables the service; unset/empty/false keeps it closed
 * (fail-closed when the var is absent). Config sets `"true"` since Michael
 * enabled it 2026-12-30.
 */
export function catalogueEnabled(env: Record<string, unknown>): boolean {
  return env.WILLS_CATALOGUE_ENABLED === "true";
}
export function clientIp(request: Request): string {
  // CF-Connecting-IP is set by Cloudflare ingress; local development uses a single bucket.
  return request.headers.get("CF-Connecting-IP") ?? "local";
}
