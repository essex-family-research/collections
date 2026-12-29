/**
 * HMAC-signed member identity verification for Wills catalogue metadata and
 * document access (platform companion contract:
 * `docs/wills-identity-contract.md`).
 *
 * The platform signs a compact identity header and forwards it on same-host
 * `/wills` and `/api/wills/*` traffic. Collections verifies the signature and
 * claims with WebCrypto and fails closed: a missing secret or a missing/
 * malformed/unverifiable header is never an identity. Direct host access
 * without a signed header is a 401.
 *
 * This module intentionally contains no signing helper: signing stays with
 * the platform (and in tests, which build signatures with `node:crypto`).
 */

export interface WillsIdentity {
  sub: string;
  role: "member" | "owner";
  aud: string;
  iat: number;
  exp: number;
  nonce: string;
}

export const IDENTITY_HEADER = "x-essex-identity";
export const SIGNATURE_HEADER = "x-essex-signature";
export const IDENTITY_AUDIENCE = "collections-wills";
/** Signed identities are valid for at most this many seconds. */
export const IDENTITY_MAX_LIFETIME_SECONDS = 60;
/** Accepted clock skew for a future `iat`, in seconds. */
export const IDENTITY_MAX_FUTURE_SKEW_SECONDS = 5;
const NONCE_MIN = 16;
const NONCE_MAX = 128;
const SUB_MAX = 128;
const control = /[\u0000-\u001f\u007f]/;
const ROLES = new Set<string>(["member", "owner"]);
/** Bound the in-memory nonce replay cache (per isolate, best effort). */
const REPLAY_CACHE_MAX = 10000;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Nonces already seen by this isolate, keyed by nonce, expiring at the value's
 * millisecond timestamp. Bounded: expired entries are purged before insertion
 * and a full cache rejects new nonces (fail closed for replay).
 */
const seenNonces = new Map<string, number>();

function purgeExpired(now: number): void {
  for (const [nonce, expiry] of seenNonces)
    if (expiry <= now) seenNonces.delete(nonce);
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value) || value.length === 0) return null;
  try {
    const binary = atob(
      value
        .replace(/-/g, "+")
        .replace(/_/g, "/") +
        "=".repeat((4 - (value.length % 4)) % 4),
    );
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Constant-time byte comparison; a length mismatch still compares every byte. */
function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

function decodeHeaderJson(headerValue: string): unknown {
  const bytes = fromBase64Url(headerValue);
  if (!bytes) return null;
  try {
    return JSON.parse(decoder.decode(bytes));
  } catch {
    return null;
  }
}

function parseClaims(headerValue: string): WillsIdentity | null {
  const value = decodeHeaderJson(headerValue);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const claims = value as Record<string, unknown>;
  const { sub, role, aud, iat, exp, nonce } = claims;
  if (
    typeof sub !== "string" ||
    sub.length === 0 ||
    sub.length > SUB_MAX ||
    control.test(sub)
  )
    return null;
  if (typeof role !== "string" || !ROLES.has(role)) return null;
  if (aud !== IDENTITY_AUDIENCE) return null;
  if (
    typeof iat !== "number" ||
    typeof exp !== "number" ||
    !Number.isInteger(iat) ||
    !Number.isInteger(exp)
  )
    return null;
  if (
    typeof nonce !== "string" ||
    nonce.length < NONCE_MIN ||
    nonce.length > NONCE_MAX ||
    control.test(nonce)
  )
    return null;
  if (exp <= iat || exp - iat > IDENTITY_MAX_LIFETIME_SECONDS) return null;
  return { sub, role: role as WillsIdentity["role"], aud, iat, exp, nonce };
}

async function signatureMatches(
  secret: string,
  headerValue: string,
  signatureHeader: string,
): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expected = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(`v1.${headerValue}`)),
  );
  const provided = fromBase64Url(signatureHeader);
  if (!provided) return false;
  return timingSafeEqualBytes(expected, provided);
}

/**
 * Verify the signed identity headers on `request`. Returns the identity, or
 * `null` for any failure — including a missing `WILLS_IDENTITY_HMAC_SECRET`,
 * a missing or malformed header, a bad signature, an expired/oversized token,
 * an unknown role/audience, or a replayed nonce. Never throws.
 *
 * @param now Current time in milliseconds (injectable for tests).
 */
export async function verifyIdentity(
  request: Request,
  env: Record<string, unknown>,
  now: number = Date.now(),
): Promise<WillsIdentity | null> {
  try {
    const secret = env.WILLS_IDENTITY_HMAC_SECRET;
    if (typeof secret !== "string" || secret.length === 0) return null;
    const headerValue = request.headers.get(IDENTITY_HEADER);
    const signatureHeader = request.headers.get(SIGNATURE_HEADER);
    if (!headerValue || !signatureHeader) return null;
    const claims = parseClaims(headerValue);
    if (!claims) return null;
    // Temporal claims before any signature work: expired or clock-skewed tokens fail.
    if (claims.exp * 1000 <= now) return null;
    if (claims.iat * 1000 > now + IDENTITY_MAX_FUTURE_SKEW_SECONDS * 1000)
      return null;
    if (!(await signatureMatches(secret, headerValue, signatureHeader)))
      return null;
    // Replay cache records only verified nonces, after signature success.
    purgeExpired(now);
    if (seenNonces.has(claims.nonce)) return null;
    if (seenNonces.size >= REPLAY_CACHE_MAX) return null;
    seenNonces.set(claims.nonce, claims.exp * 1000 + 60_000);
    return claims;
  } catch {
    return null;
  }
}

/** Fail-closed 401 for member-only routes; JSON, never cached. */
export function unauthorizedResponse(): Response {
  return new Response(
    JSON.stringify({
      error: { code: "unauthorized", message: "Member sign-in is required." },
    }),
    {
      status: 401,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

/**
 * Returns the verified identity, or a 401 response. Callers forward the
 * result when it is a Response:
 * `const identity = await requireMember(request, env);
 * if (identity instanceof Response) return identity;`
 */
export async function requireMember(
  request: Request,
  env: Record<string, unknown>,
  now?: number,
): Promise<WillsIdentity | Response> {
  const identity = await verifyIdentity(request, env, now);
  return identity ?? unauthorizedResponse();
}
