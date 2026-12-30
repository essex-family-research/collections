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
 * Replay protection is a database claim, not per-isolate memory: after the
 * signature verifies, the nonce is claimed exactly once via
 * `collections.claim_nonce` (migration 003, SECURITY DEFINER) in Neon, so a
 * token replayed against a different isolate within its 60-second window is
 * still rejected. There is deliberately no in-memory fallback — if the claim
 * cannot run (missing split DB URL, Neon unreachable), verification fails
 * closed as unavailable (503), never as an authorized identity.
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

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Claims a nonce for single use. Resolves `true` when this caller won the
 * claim, `false` when the nonce was already claimed (replay). Throws when
 * the claim store is unreachable; callers must fail closed.
 */
export type NonceClaim = (nonce: string, exp: number) => Promise<boolean>;

/** Structural subset of the repository Db the claim query needs. */
export interface NonceClaimDb {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<Record<string, unknown>[]>;
}

/** The nonce claim could not run at all (no DB configured / DB error). */
export class NonceClaimUnavailable extends Error {
  constructor() {
    super("nonce claim unavailable");
    this.name = "NonceClaimUnavailable";
  }
}

/**
 * Build a {@link NonceClaim} backed by `collections.claim_nonce` in Neon.
 * The reader and media roles both hold EXECUTE on that function (migration
 * 003) and nothing on the nonce table itself.
 */
export function nonceClaimFromDb(db: NonceClaimDb): NonceClaim {
  return async (nonce, exp) => {
    const rows = await db.query(
      "SELECT collections.claim_nonce($1, to_timestamp($2)) AS claimed",
      [nonce, exp],
    );
    return rows[0]?.claimed === true;
  };
}

/** A claim that always fails closed as unavailable (missing DB URL). */
export function unavailableNonceClaim(): NonceClaim {
  return async () => {
    throw new NonceClaimUnavailable();
  };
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
 * Verify signature and claims only — no nonce claim, no database access.
 * Returns the identity, or `null` for any failure: missing secret, missing
 * or malformed header, bad signature, expired/oversized token, unknown
 * role/audience. A guest or forged request therefore never touches the
 * database. Callers MUST still claim the nonce via {@link claimIdentityNonce}
 * before serving member data; use {@link verifyIdentity} for the combined
 * check when route ordering does not matter.
 *
 * @param now Current time in milliseconds (injectable for tests).
 */
export async function verifyIdentitySignature(
  request: Request,
  env: Record<string, unknown>,
  now: number = Date.now(),
): Promise<WillsIdentity | null> {
  try {
    const secret = env.COLLECTIONS_IDENTITY_HMAC_SECRET;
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
    return claims;
  } catch {
    return null;
  }
}

/**
 * Claim a verified identity's nonce for single use across all isolates.
 * Resolves `true` for the first use and `false` for a replay. Throws
 * {@link NonceClaimUnavailable} when no claim function is configured or the
 * claim store errors — fail closed, never fall back to per-isolate memory.
 */
export async function claimIdentityNonce(
  identity: WillsIdentity,
  claim: NonceClaim | undefined,
): Promise<boolean> {
  if (!claim) throw new NonceClaimUnavailable();
  try {
    return await claim(identity.nonce, identity.exp);
  } catch (cause) {
    if (cause instanceof NonceClaimUnavailable) throw cause;
    throw new NonceClaimUnavailable();
  }
}

/**
 * Full verification: signature/claims, then the database nonce claim.
 * Returns the identity, or `null` for any verification failure including a
 * replayed nonce. Throws {@link NonceClaimUnavailable} when the claim cannot
 * run (missing DB configuration or claim-store error) so routes can answer
 * 503 instead of authorizing or misreporting a sign-in problem.
 */
export async function verifyIdentity(
  request: Request,
  env: Record<string, unknown>,
  now: number = Date.now(),
  claim?: NonceClaim,
): Promise<WillsIdentity | null> {
  const identity = await verifyIdentitySignature(request, env, now);
  if (!identity) return null;
  const claimed = await claimIdentityNonce(identity, claim);
  return claimed ? identity : null;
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

/** Fail-closed 503 when the nonce claim store cannot run; JSON, never cached. */
export function identityUnavailableResponse(): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: "service_unavailable",
        message: "Member sign-in is temporarily unavailable.",
      },
    }),
    {
      status: 503,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
}

/**
 * Returns the verified identity, or a 401 response (401 for a guest, forged,
 * expired, or replayed identity; 503 when the nonce claim cannot run).
 * Callers forward the result when it is a Response:
 * `const identity = await requireMember(request, env, now, claim);
 * if (identity instanceof Response) return identity;`
 */
export async function requireMember(
  request: Request,
  env: Record<string, unknown>,
  now?: number,
  claim?: NonceClaim,
): Promise<WillsIdentity | Response> {
  try {
    const identity = await verifyIdentity(request, env, now, claim);
    return identity ?? unauthorizedResponse();
  } catch (cause) {
    if (cause instanceof NonceClaimUnavailable)
      return identityUnavailableResponse();
    throw cause;
  }
}
