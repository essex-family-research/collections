/**
 * Admin/Editor Scalar API docs gate (add-scalar-api-docs + docs sign-in).
 *
 * Both the reference page (/api/docs) and the OpenAPI document
 * (/api/docs/openapi.json) require a signed-in ADMIN or EDITOR grant,
 * checked for the CURRENT grant on every request. Two credential paths:
 *
 * 1. Assertion header (existing): platform-minted assertion verified by
 *    verifyAdminActor (signature/audience/expiry/action, single-use nonce
 *    claimed in durable storage), then studio authorize. On top of the
 *    shared Admin/Editor matrix this gate additionally requires a human
 *    (USER) actor and no studio-service assertion — member (legacy
 *    collections-wills ticket), Muse and internal service assertions
 *    never open the docs.
 * 2. Docs cookie (new): a browser can never present assertion headers, so
 *    the platform entry route mints a short-lived (120s) signed ticket;
 *    POST /api/docs/exchange verifies it and converts it to the
 *    `essexfr.docs` cookie (same signed format, 1800s). The gate verifies
 *    the cookie signature/audience/expiry, then STILL runs studio
 *    authorize for the CURRENT grant on every request.
 *
 * Ticket/cookie wire format (platform lane must mint exactly this):
 *   token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(
 *     payload_b64, key)); payload {v:1, aud:"collections-docs", sub,
 *     role:"ADMIN"|"EDITOR", kind:"USER", exp, nonce:<hex>}.
 *   Key on this side: COLLECTIONS_ADMIN_ASSERTION_SECRET (never logged);
 *   a configured secret shorter than 16 chars fails closed (503).
 *
 * Token-purpose separation (typ): platform tickets carry NO typ claim.
 * The docs cookie is minted ONLY by this side's exchange and carries
 * typ:"docs-cookie". The exchange requires the absence of typ (so a
 * docs cookie cannot be replayed as a fresh ticket), and the cookie
 * gate requires typ:"docs-cookie" (so a platform ticket cannot be used
 * directly as the long-lived cookie). verifyDocsToken itself also
 * enforces kind:"USER" and role ADMIN|EDITOR (defense in depth, not
 * only actorFromDocsClaims).
 *
 * The assertion action is CATALOGUE_READ, the existing read action the
 * platform already mints and studio already authorizes; a dedicated
 * DOCS_READ action would need platform minting + studio authorize support
 * first (recorded in the OpenSpec design).
 *
 * Fail closed: missing/invalid credential 401, non-Admin/Editor 403,
 * assertion/authorize infrastructure unavailable or unconfigured 503 —
 * always with no spec bytes and no Scalar bundle reference in the body.
 * A 401 to an HTML (browser) request instead 302-redirects to the
 * platform docs entry route, which signs the user in and mints a ticket.
 * Responses are no-store + noindex. The spec is imported from src (never
 * public/), so it is not reachable as a static asset.
 */
import { studioAuthorizer, verifyAdminActor, type AdminActor, type AuthorizeResult } from "../admin/auth.ts";
import { AdminError, dependencyUnavailable, errorResponse, forbidden, rateLimited, requestIdOf, unauthenticated, type AdminAction } from "../admin/contracts.ts";
import { allowRequest, clientIp } from "../wills/server/http.ts";
import { nonceClaimFromDb } from "../wills/server/identity.ts";
import { dbFromUrl } from "../wills/server/repository.ts";

export interface DocsDeps {
  claimNonce?: (nonce: string, exp: number) => Promise<boolean>;
  authorize?: (actor: AdminActor, action: AdminAction) => Promise<AuthorizeResult>;
  now?: () => number;
}

export const DOCS_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export const DOCS_AUDIENCE = "collections-docs";
export const DOCS_COOKIE_NAME = "essexfr.docs";
export const DOCS_COOKIE_TTL_SECONDS = 1800;
export const PLATFORM_DOCS_ENTRY_URL =
  "https://essexfr-platform-preview.wudessex.workers.dev/admin/api-docs/collections";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - value.length % 4) % 4));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch { return null; }
}
function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}
async function hmacSha256(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}
function randomHex(bytes = 16): string {
  return [...crypto.getRandomValues(new Uint8Array(bytes))]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}
const nowSecOf = (deps: DocsDeps) => Math.floor((deps.now?.() ?? Date.now()) / 1000);

export interface DocsTokenClaims {
  sub: string; role: string; kind: string; exp: number; nonce: string;
  typ?: string;
}

export type DocsTokenPurpose = "ticket" | "cookie";
export const DOCS_COOKIE_TYP = "docs-cookie";
export const DOCS_SECRET_MIN_LENGTH = 16;

/** Mint a docs ticket/cookie token in the exact agreed format. */
export async function signDocsToken(
  payload: Record<string, unknown>, secret: string,
): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(payload)));
  return `${payloadB64}.${toBase64Url(await hmacSha256(secret, payloadB64))}`;
}

/**
 * Verify a docs ticket/cookie token: signature, v, audience, expiry,
 * token purpose (typ) and kind/role. Malformed/bad signature/wrong
 * audience/expired/wrong purpose => 401; kind/role mismatch => 403;
 * missing or too-short (<16) key => 503 (fail closed).
 */
export async function verifyDocsToken(
  token: string, secret: unknown, nowSec: number, purpose?: DocsTokenPurpose,
): Promise<DocsTokenClaims> {
  if (typeof secret !== "string" || secret.length < DOCS_SECRET_MIN_LENGTH)
    throw dependencyUnavailable("API docs are not configured.");
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 2 || !parts[0] || !parts[1])
    throw unauthenticated("Docs sign-in is invalid or expired.");
  const payloadBytes = fromBase64Url(parts[0]);
  const provided = fromBase64Url(parts[1]);
  if (!payloadBytes || !provided)
    throw unauthenticated("Docs sign-in is invalid or expired.");
  const expected = await hmacSha256(secret, parts[0]);
  if (!timingSafeEqual(expected, provided))
    throw unauthenticated("Docs sign-in is invalid or expired.");
  let parsed: unknown;
  try { parsed = JSON.parse(decoder.decode(payloadBytes)); }
  catch { throw unauthenticated("Docs sign-in is invalid or expired."); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw unauthenticated("Docs sign-in is invalid or expired.");
  const claims = parsed as Record<string, unknown>;
  if (claims.v !== 1 || claims.aud !== DOCS_AUDIENCE ||
      typeof claims.sub !== "string" || claims.sub.length === 0 || claims.sub.length > 128 ||
      typeof claims.role !== "string" || typeof claims.kind !== "string" ||
      typeof claims.exp !== "number" || !Number.isInteger(claims.exp) || claims.exp <= nowSec ||
      typeof claims.nonce !== "string" || !/^[0-9a-f]{16,128}$/i.test(claims.nonce) ||
      (claims.typ !== undefined && typeof claims.typ !== "string"))
    throw unauthenticated("Docs sign-in is invalid or expired.");
  // Purpose separation: tickets (platform-minted) have no typ claim;
  // cookies (minted by the exchange below) must carry typ:"docs-cookie".
  if (purpose === "cookie" && claims.typ !== DOCS_COOKIE_TYP)
    throw unauthenticated("Docs sign-in is invalid or expired.");
  if (purpose === "ticket" && claims.typ !== undefined)
    throw unauthenticated("Docs sign-in is invalid or expired.");
  // Defense in depth: the verifier itself enforces the human Admin/Editor
  // requirement, not only actorFromDocsClaims (403, not 401, for a validly
  // signed token whose kind/role does not qualify).
  if (claims.kind !== "USER")
    throw forbidden("A human Admin or Editor sign-in is required for the API docs.");
  if (claims.role !== "ADMIN" && claims.role !== "EDITOR")
    throw forbidden("A current Admin or Editor grant is required for the API docs.");
  return {
    sub: claims.sub, role: claims.role, kind: claims.kind,
    exp: claims.exp, nonce: claims.nonce,
    ...(typeof claims.typ === "string" ? { typ: claims.typ } : {}),
  };
}

function docsCookieFrom(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === DOCS_COOKIE_NAME)
      return part.slice(eq + 1).trim() || null;
  }
  return null;
}

/** Build an actor from verified docs-token claims and re-check the CURRENT grant. */
async function actorFromDocsClaims(
  claims: DocsTokenClaims, env: Record<string, unknown>, deps: DocsDeps,
): Promise<AdminActor> {
  if (claims.kind !== "USER")
    throw forbidden("A human Admin or Editor sign-in is required for the API docs.");
  if (claims.role !== "ADMIN" && claims.role !== "EDITOR")
    throw forbidden("A current Admin or Editor grant is required for the API docs.");
  const actor: AdminActor = {
    assertionId: crypto.randomUUID(), actorKind: "USER", actorId: claims.sub,
    grant: claims.role, grantVersion: null, service: null,
  };
  let result: AuthorizeResult;
  try { result = await (deps.authorize ?? studioAuthorizer(env))(actor, "CATALOGUE_READ"); }
  catch { throw dependencyUnavailable("Grant check is temporarily unavailable."); }
  if (!result.allowed || (result.role !== "ADMIN" && result.role !== "EDITOR"))
    throw forbidden("A current Admin or Editor grant is required for the API docs.");
  return { ...actor, grant: result.role, grantVersion: result.grantVersion };
}

async function requireDocsAdminViaCookie(
  request: Request, env: Record<string, unknown>, deps: DocsDeps,
): Promise<AdminActor | null> {
  const cookie = docsCookieFrom(request);
  if (!cookie) return null;
  let claims: DocsTokenClaims;
  try {
    claims = await verifyDocsToken(cookie, env.COLLECTIONS_ADMIN_ASSERTION_SECRET, nowSecOf(deps), "cookie");
  } catch (error) {
    // Unconfigured/too-short key (503) and kind/role mismatch (403) fail
    // closed; only an invalid/expired/wrong-purpose cookie (401) falls
    // back to the assertion-header path (which 401s with no assertion).
    if (error instanceof AdminError && error.status !== 401) throw error;
    if (!(error instanceof AdminError)) throw error;
    return null;
  }
  return actorFromDocsClaims(claims, env, deps);
}

export async function requireDocsAdmin(
  request: Request, env: Record<string, unknown>, deps: DocsDeps = {},
): Promise<AdminActor> {
  if (!allowRequest(clientIp(request))) throw rateLimited();
  const viaCookie = await requireDocsAdminViaCookie(request, env, deps);
  if (viaCookie) return viaCookie;
  const dbUrl = env.COLLECTIONS_ADMIN_DATABASE_URL;
  const claimNonce = deps.claimNonce ??
    (typeof dbUrl === "string" && dbUrl
      ? nonceClaimFromDb(dbFromUrl(dbUrl))
      : async () => { throw new Error("nonce store not configured"); });
  const actor = await verifyAdminActor(request, env, "CATALOGUE_READ", {
    claimNonce,
    authorize: deps.authorize ?? studioAuthorizer(env),
  });
  if ((actor.grant !== "ADMIN" && actor.grant !== "EDITOR") || actor.actorKind !== "USER" || actor.service != null)
    throw forbidden("A current Admin or Editor grant is required for the API docs.");
  return actor;
}

export type DocsPageAuth =
  | { authorized: true; actor: AdminActor }
  | { authorized: false; status: number; message: string; redirect?: string };

const wantsHtml = (request: Request) =>
  (request.headers.get("accept") ?? "").includes("text/html");

/** 401 + browser (HTML) request => send the user to the platform sign-in entry. */
export function docsRedirectResponse(): Response {
  return new Response("", {
    status: 302,
    headers: { Location: PLATFORM_DOCS_ENTRY_URL, ...DOCS_HEADERS },
  });
}

/** Page gate: never throws; the Astro page renders only a generic message. */
export async function docsPageAuth(
  request: Request, env: Record<string, unknown>, deps: DocsDeps = {},
): Promise<DocsPageAuth> {
  try {
    return { authorized: true, actor: await requireDocsAdmin(request, env, deps) };
  } catch (error) {
    const e = error instanceof AdminError ? error : null;
    const status = e?.status ?? 503;
    return {
      authorized: false,
      status,
      message: e?.message ?? "API docs are temporarily unavailable.",
      ...(status === 401 && wantsHtml(request) ? { redirect: PLATFORM_DOCS_ENTRY_URL } : {}),
    };
  }
}

/** Spec endpoint: JSON only after the docs gate; errors carry no spec bytes. */
export async function docsSpecResponse(
  request: Request, env: Record<string, unknown>, spec: unknown, deps: DocsDeps = {},
): Promise<Response> {
  try {
    await requireDocsAdmin(request, env, deps);
    return new Response(JSON.stringify(spec), {
      headers: { "Content-Type": "application/json; charset=utf-8", ...DOCS_HEADERS },
    });
  } catch (error) {
    const e = error instanceof AdminError ? error : null;
    if ((e?.status ?? 503) === 401 && wantsHtml(request)) return docsRedirectResponse();
    const response = errorResponse(error, requestIdOf(request));
    for (const [name, value] of Object.entries(DOCS_HEADERS))
      response.headers.set(name, value);
    return response;
  }
}

/**
 * POST /api/docs/exchange: convert a platform-minted ticket (120s) into
 * the docs cookie (1800s) after the same studio authorize check the gate
 * runs. Any failure => JSON error 401/403/503, no cookie, no spec bytes.
 */
export async function docsExchangeResponse(
  request: Request, env: Record<string, unknown>, deps: DocsDeps = {},
): Promise<Response> {
  try {
    if (!allowRequest(clientIp(request))) throw rateLimited();
    let body: unknown;
    try { body = await request.json(); }
    catch { throw unauthenticated("A docs sign-in ticket is required."); }
    const token = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).token : null;
    if (typeof token !== "string" || token.length === 0)
      throw unauthenticated("A docs sign-in ticket is required.");
    const secret = env.COLLECTIONS_ADMIN_ASSERTION_SECRET;
    const claims = await verifyDocsToken(token, secret, nowSecOf(deps), "ticket");
    const actor = await actorFromDocsClaims(claims, env, deps);
    const cookieToken = await signDocsToken({
      v: 1, aud: DOCS_AUDIENCE, sub: actor.actorId, role: actor.grant,
      kind: "USER", typ: DOCS_COOKIE_TYP,
      exp: nowSecOf(deps) + DOCS_COOKIE_TTL_SECONDS, nonce: randomHex(),
    }, secret as string);
    return new Response(JSON.stringify({ redirect: "/api/docs" }), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Set-Cookie": `${DOCS_COOKIE_NAME}=${cookieToken}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${DOCS_COOKIE_TTL_SECONDS}`,
        ...DOCS_HEADERS,
      },
    });
  } catch (error) {
    const response = errorResponse(error, requestIdOf(request));
    for (const [name, value] of Object.entries(DOCS_HEADERS))
      response.headers.set(name, value);
    return response;
  }
}

/**
 * GET /api/docs/exchange: public bootstrap page (noindex, no spec, no
 * Scalar bundle). Inline JS reads the ticket from the #t= fragment (never
 * sent to the server in the URL), POSTs it to the exchange endpoint and
 * navigates to the returned redirect.
 */
export function docsExchangePageResponse(): Response {
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>Collections API docs sign-in</title>
  </head>
  <body>
    <main>
      <h1>Collections API docs</h1>
      <p id="msg">Signing you in...</p>
    </main>
    <script>
      const msg = document.getElementById("msg");
      const token = new URLSearchParams(location.hash.slice(1)).get("t");
      history.replaceState(null, "", location.pathname);
      if (!token) {
        msg.textContent = "Sign-in ticket missing. Open the API docs from the platform Admin page.";
      } else {
        fetch("/api/docs/exchange", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        }).then(async (res) => {
          if (!res.ok) throw new Error("exchange failed");
          const data = await res.json();
          location.replace(data.redirect || "/api/docs");
        }).catch(() => {
          msg.textContent = "Sign-in failed. Open the API docs from the platform Admin page.";
        });
      }
    </script>
  </body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      ...DOCS_HEADERS,
      "Content-Security-Policy":
        "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
        "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    },
  });
}
