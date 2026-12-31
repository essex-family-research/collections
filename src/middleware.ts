/**
 * Same-domain middleware (openspec change same-domain-collections-namespace).
 *
 * 1. Fail-closed 404 for the /collections admin/docs/health blocklist.
 * 2. 308 canonical redirect for exact `/maps` and `/wills` (query
 *    preserved) — skipped while `isPrerendered`, because at build time the
 *    prerender "request" must still emit the static page; at runtime a
 *    prerendered route is served by the asset layer before this runs.
 * 3. Security headers (strict same-origin CSP, nosniff, Referrer-Policy)
 *    added only when absent — an existing CSP (Scalar docs) or
 *    Cache-Control is never overridden, and no CORS header is ever added.
 *
 * Pure logic lives in src/lib/routing.ts (unit-tested there).
 */
import { defineMiddleware } from "astro:middleware";
import {
  canonicalLocation,
  isBlockedCollectionsPath,
  securityHeaders,
} from "./lib/routing";

function applySecurityHeaders(headers: Headers): void {
  for (const [name, value] of Object.entries(securityHeaders())) {
    if (!headers.has(name)) headers.set(name, value);
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname, search } = context.url;

  if (isBlockedCollectionsPath(pathname)) {
    return applyTo(
      new Response("Not found", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      }),
    );
  }

  const location = context.isPrerendered
    ? null
    : canonicalLocation(pathname, search);
  if (location !== null) {
    return applyTo(
      new Response(null, { status: 308, headers: { Location: location } }),
    );
  }

  const response = await next();
  return applyTo(response);
});

function applyTo(response: Response): Response {
  applySecurityHeaders(response.headers);
  return response;
}
