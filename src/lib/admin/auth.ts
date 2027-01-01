/**
 * Admin actor assertion verification (tasks 3.5/3.6/3.9 integration seam).
 *
 * Platform mints a short-lived signed assertion after studio session/token
 * resolution; collections verifies signature/audience/expiry/action, claims
 * the nonce once in durable storage, then asks studio's internal
 * POST /api/admin/authorize for the CURRENT grant on every request
 * (including idempotent replay). Studio unavailable => 503, no write.
 * The legacy `collections-wills` member ticket never authorizes Admin work.
 *
 * Wire format (integration point — platform lane must mint exactly this):
 *   x-essex-admin-assertion: base64url(JSON {assertionId, actorKind: USER|MUSE,
 *     actorId, grant: ADMIN|EDITOR, grantVersion, action, aud:
 *     "collections-admin-v1", iat, exp (<= iat+60), nonce,
 *     service?: "studio" (required for STATS_READ / ELIGIBILITY_EVALUATE /
 *     DECISION_APPLY internal calls only)})
 *   Signature is unpadded base64url(HMAC-SHA256(secret, "v1." + assertion))
 *   where assertion is the exact header value; secret value parity:
 *   COLLECTIONS_ADMIN_ASSERTION_SECRET here == ADMIN_ASSERTION_HMAC_SECRET
 *   on the platform (same shared value, different env names).
 *   x-essex-admin-signature: base64url(HMAC-SHA256(secret, `v1.<assertion>`))
 * Secret env: COLLECTIONS_ADMIN_ASSERTION_SECRET (never committed/logged).
 * Studio call: env.STUDIO service binding fetch, else STUDIO_AUTHORIZE_URL;
 * BOTH paths send header x-internal-secret: STUDIO_SERVICE_CREDENTIAL
 * (value parity: STUDIO_SERVICE_CREDENTIAL here == INTERNAL_BINDING_SECRET
 * on studio — same shared value, different env names; rotate together).
 * The header is required even with a service binding because a binding
 * carries no caller identity; studio rejects a missing/short secret on
 * every /api/* with 503, so an absent/short credential here fails closed
 * before any fetch.
 */
import {
  ADMIN_ACTIONS, dependencyUnavailable, forbidden, isUuid, unauthenticated,
  type AdminAction,
} from "./contracts.ts";

export interface AdminActor {
  assertionId: string; actorKind: "USER" | "MUSE"; actorId: string;
  grant: "ADMIN" | "EDITOR"; grantVersion: number | null;
  /** "studio" only on internal studio-service assertions (stats/eligibility/decision). */
  service?: string | null;
}
/**
 * Per-action role matrix (design.md operation table). Catalogue read/write/
 * publish/upload/export: current ADMIN or EDITOR grant. Stats, eligibility
 * and decision-apply are internal studio-service calls only: the assertion
 * must carry service="studio" with a human/service actor (never Muse) in
 * addition to a current grant confirmed by studio /authorize. Muse (scoped
 * Editor) may not export, apply decisions, read stats or evaluate
 * eligibility; Muse publish additionally needs the auto-publish switch
 * (OFF by default) and a PASS eligibility recheck in service.ts.
 */
export const SERVICE_ONLY_ACTIONS: readonly AdminAction[] = [
  "STATS_READ", "ELIGIBILITY_EVALUATE", "DECISION_APPLY",
];
export function roleAllowedForAction(
  action: AdminAction, role: "ADMIN" | "EDITOR" | null,
  actorKind: "USER" | "MUSE", service: string | null | undefined,
): boolean {
  if (role !== "ADMIN" && role !== "EDITOR") return false;
  if ((SERVICE_ONLY_ACTIONS as readonly string[]).includes(action))
    return service === "studio" && actorKind === "USER";
  if (actorKind === "MUSE" && action === "CATALOGUE_EXPORT") return false;
  return true;
}
export interface AuthorizeResult { allowed: boolean; role: "ADMIN" | "EDITOR" | null; grantVersion: number | null }
export interface AdminAuthDeps {
  claimNonce: (nonce: string, exp: number) => Promise<boolean>;
  authorize: (actor: AdminActor, action: AdminAction) => Promise<AuthorizeResult>;
  now?: () => number;
}
export const ASSERTION_HEADER = "x-essex-admin-assertion";
export const ASSERTION_SIGNATURE_HEADER = "x-essex-admin-signature";
export const ASSERTION_AUDIENCE = "collections-admin-v1";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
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

export async function verifyAdminActor(
  request: Request, env: Record<string, unknown>, action: AdminAction, deps: AdminAuthDeps,
): Promise<AdminActor> {
  const header = request.headers.get(ASSERTION_HEADER);
  const signature = request.headers.get(ASSERTION_SIGNATURE_HEADER);
  if (!header || !signature) throw unauthenticated("Admin sign-in is required.");
  const secret = env.COLLECTIONS_ADMIN_ASSERTION_SECRET;
  if (typeof secret !== "string" || secret.length === 0)
    throw dependencyUnavailable("Admin authorization is not configured.");
  const bytes = fromBase64Url(header);
  if (!bytes) throw unauthenticated("Admin assertion is malformed.");
  let parsed: unknown;
  try { parsed = JSON.parse(decoder.decode(bytes)); }
  catch { throw unauthenticated("Admin assertion is malformed."); }
  // A JSON null / scalar / array assertion is unauthenticated, never a 503.
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw unauthenticated("Admin assertion is malformed.");
  const claims = parsed as Record<string, unknown>;
  const nowSec = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const { assertionId, actorKind, actorId, grant, grantVersion, aud, iat, exp, nonce } = claims;
  if (!isUuid(assertionId) || (actorKind !== "USER" && actorKind !== "MUSE") ||
      typeof actorId !== "string" || actorId.length === 0 || actorId.length > 128 ||
      aud !== ASSERTION_AUDIENCE ||
      typeof iat !== "number" || typeof exp !== "number" ||
      !Number.isInteger(iat) || !Number.isInteger(exp) ||
      exp <= iat || exp - iat > 60 || exp <= nowSec || iat > nowSec + 5 ||
      typeof nonce !== "string" || nonce.length < 16 || nonce.length > 128)
    throw unauthenticated("Admin assertion is invalid or expired.");
  if (claims.action !== action || !(ADMIN_ACTIONS as readonly string[]).includes(String(claims.action)))
    throw forbidden("This assertion does not permit the requested action.");
  if (grant !== "ADMIN" && grant !== "EDITOR")
    throw forbidden("A current Admin or Editor grant is required.");
  const service = typeof claims.service === "string" ? claims.service : null;
  if (claims.service !== undefined && service === null)
    throw unauthenticated("Admin assertion is invalid or expired.");
  if (!roleAllowedForAction(action, grant, actorKind, service))
    throw forbidden("This assertion does not permit the requested action.");
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(`v1.${header}`)));
  const provided = fromBase64Url(signature);
  if (!provided || !timingSafeEqual(expected, provided))
    throw unauthenticated("Admin assertion signature is invalid.");
  let claimed: boolean;
  try { claimed = await deps.claimNonce(nonce, exp); }
  catch { throw dependencyUnavailable("Admin authorization is temporarily unavailable."); }
  if (!claimed) throw forbidden("This assertion was already used.");
  const actor: AdminActor = {
    assertionId, actorKind, actorId, grant, service,
    grantVersion: typeof grantVersion === "number" ? grantVersion : null,
  };
  let result: AuthorizeResult;
  try { result = await deps.authorize(actor, action); }
  catch { throw dependencyUnavailable("Grant check is temporarily unavailable."); }
  if (!result.allowed || (result.role !== "ADMIN" && result.role !== "EDITOR") ||
      !roleAllowedForAction(action, result.role, actorKind, service))
    throw forbidden("A current Admin or Editor grant is required.");
  return { ...actor, grant: result.role, grantVersion: result.grantVersion };
}

/** Minimum accepted STUDIO_SERVICE_CREDENTIAL length (fail-closed floor). */
const MIN_SERVICE_CREDENTIAL_LENGTH = 16;

/** Default studio authorize caller from env (service binding or URL+credential). */
export function studioAuthorizer(env: Record<string, unknown>) {
  return async (actor: AdminActor, action: AdminAction): Promise<AuthorizeResult> => {
    // Fail closed BEFORE any fetch: studio requires header x-internal-secret
    // on every /api/* (missing/short secret => 503 there), so an absent or
    // short credential must never trigger a request on either path.
    const credential = env.STUDIO_SERVICE_CREDENTIAL;
    if (typeof credential !== "string" || credential.length < MIN_SERVICE_CREDENTIAL_LENGTH)
      throw new Error("studio authorize not configured");
    const body = JSON.stringify({
      assertionId: actor.assertionId, actorKind: actor.actorKind,
      actorId: actor.actorId, requiredAction: action,
    });
    const init: RequestInit = {
      method: "POST", body,
      headers: { "Content-Type": "application/json", "x-internal-secret": credential },
      signal: AbortSignal.timeout(3000),
    };
    let response: Response;
    const binding = env.STUDIO as { fetch?: (url: string, init: RequestInit) => Promise<Response> } | undefined;
    if (binding && typeof binding.fetch === "function") {
      response = await binding.fetch("https://studio.internal/api/admin/authorize", init);
    } else if (typeof env.STUDIO_AUTHORIZE_URL === "string" && env.STUDIO_AUTHORIZE_URL) {
      response = await fetch(env.STUDIO_AUTHORIZE_URL, init);
    } else {
      throw new Error("studio authorize not configured");
    }
    if (response.status === 403) return { allowed: false, role: null, grantVersion: null };
    if (!response.ok) throw new Error(`studio authorize ${response.status}`);
    const parsed = await response.json() as { data?: AuthorizeResult };
    if (!parsed.data || typeof parsed.data.allowed !== "boolean") throw new Error("bad authorize body");
    return parsed.data;
  };
}
