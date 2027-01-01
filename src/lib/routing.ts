/**
 * Pure same-domain routing helpers (openspec change
 * same-domain-collections-namespace). `src/middleware.ts` is a thin
 * adapter over these; unit tests exercise them directly with no server.
 *
 * Everything here is fail-closed and same-origin only: no CORS, no cookie
 * handling, no widening of any existing header.
 */

/** Exact slashless page forms that 308 to their canonical trailing slash. */
const CANONICAL_PAGES = ["/maps", "/wills"] as const;

/**
 * Canonical trailing-slash redirect for the exact slashless page forms.
 * Returns the full Location value (target + query, query preserved) or
 * `null` when the path is not an exact match — `/maps/`, `/maps/foo`,
 * `/mapsworthy`, `/wills/` etc. are never touched.
 */
export function canonicalLocation(pathname: string, search: string): string | null {
  const target = CANONICAL_PAGES.find((page) => page === pathname);
  if (target === undefined) return null;
  return `${target}/${search ?? ""}`;
}

/**
 * Fail-closed `/collections` namespace blocklist: admin, Scalar docs and
 * health are deliberately absent from the namespace (no route files exist)
 * and are 404'd explicitly anyway. Raw prefix match so
 * `/collections/api/administrator`-style paths are blocked too.
 */
const BLOCKED_PREFIXES = [
  "/collections/api/admin",
  "/collections/api/docs",
  "/collections/api/health",
  "/collections/admin",
  "/collections/docs",
] as const;

export function isBlockedCollectionsPath(pathname: string): boolean {
  return BLOCKED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Strict same-origin CSP. `style-src` keeps `'unsafe-inline'` for existing
 * inline style attributes and CSS-in-JS style injection; `script-src` stays
 * `'self'` only — no `unsafe-eval`, no wildcards.
 */
export const CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; connect-src 'self'; worker-src 'self' blob:; " +
  "font-src 'self' data:; object-src 'none'; base-uri 'self'; " +
  "frame-ancestors 'none'; form-action 'self'";

export const REFERRER_POLICY = "strict-origin-when-cross-origin";

/**
 * Headers middleware adds ONLY when absent (never overrides an existing
 * CSP/Referrer-Policy — the Scalar docs page keeps its own stricter pair —
 * and never touches Cache-Control). No CORS headers, no cookies, ever.
 */
export function securityHeaders(): Record<string, string> {
  return {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": REFERRER_POLICY,
  };
}
