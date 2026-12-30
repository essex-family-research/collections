/**
 * Admin-only Scalar API docs gate (add-scalar-api-docs).
 *
 * Both the reference page (/api/docs) and the OpenAPI document
 * (/api/docs/openapi.json) require a signed-in ADMIN grant, checked exactly
 * like existing Admin routes: platform-minted assertion verified by
 * verifyAdminActor (signature/audience/expiry/action, single-use nonce
 * claimed in durable storage), then studio authorize for the CURRENT grant
 * on every request. On top of the shared Admin/Editor matrix this gate
 * additionally requires role ADMIN, a human (USER) actor, and no
 * studio-service assertion — EDITOR, member (legacy collections-wills
 * ticket), Muse and internal service assertions never open the docs.
 *
 * The assertion action is CATALOGUE_READ, the existing read action the
 * platform already mints and studio already authorizes; a dedicated
 * DOCS_READ action would need platform minting + studio authorize support
 * first (recorded in the OpenSpec design). ADMIN-only is enforced here
 * after authorize, so reusing the read action does not widen access.
 *
 * Fail closed: missing assertion 401, non-Admin 403, assertion/authorize/
 * nonce infrastructure unavailable or unconfigured 503 — always with no
 * spec bytes and no Scalar bundle reference in the body. Responses are
 * no-store + noindex. The spec is imported from src (never public/), so it
 * is not reachable as a static asset.
 */
import { studioAuthorizer, verifyAdminActor, type AdminActor, type AuthorizeResult } from "../admin/auth.ts";
import { AdminError, errorResponse, forbidden, rateLimited, requestIdOf, type AdminAction } from "../admin/contracts.ts";
import { allowRequest, clientIp } from "../wills/server/http.ts";
import { nonceClaimFromDb } from "../wills/server/identity.ts";
import { dbFromUrl } from "../wills/server/repository.ts";

export interface DocsDeps {
  claimNonce?: (nonce: string, exp: number) => Promise<boolean>;
  authorize?: (actor: AdminActor, action: AdminAction) => Promise<AuthorizeResult>;
}

export const DOCS_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export async function requireDocsAdmin(
  request: Request, env: Record<string, unknown>, deps: DocsDeps = {},
): Promise<AdminActor> {
  if (!allowRequest(clientIp(request))) throw rateLimited();
  const dbUrl = env.COLLECTIONS_ADMIN_DATABASE_URL;
  const claimNonce = deps.claimNonce ??
    (typeof dbUrl === "string" && dbUrl
      ? nonceClaimFromDb(dbFromUrl(dbUrl))
      : async () => { throw new Error("nonce store not configured"); });
  const actor = await verifyAdminActor(request, env, "CATALOGUE_READ", {
    claimNonce,
    authorize: deps.authorize ?? studioAuthorizer(env),
  });
  if (actor.grant !== "ADMIN" || actor.actorKind !== "USER" || actor.service != null)
    throw forbidden("A current Admin grant is required for the API docs.");
  return actor;
}

export type DocsPageAuth =
  | { authorized: true; actor: AdminActor }
  | { authorized: false; status: number; message: string };

/** Page gate: never throws; the Astro page renders only a generic message. */
export async function docsPageAuth(
  request: Request, env: Record<string, unknown>, deps: DocsDeps = {},
): Promise<DocsPageAuth> {
  try {
    return { authorized: true, actor: await requireDocsAdmin(request, env, deps) };
  } catch (error) {
    const e = error instanceof AdminError ? error : null;
    return {
      authorized: false,
      status: e?.status ?? 503,
      message: e?.message ?? "API docs are temporarily unavailable.",
    };
  }
}

/** Spec endpoint: JSON only after the Admin gate; errors carry no spec bytes. */
export async function docsSpecResponse(
  request: Request, env: Record<string, unknown>, spec: unknown, deps: DocsDeps = {},
): Promise<Response> {
  try {
    await requireDocsAdmin(request, env, deps);
    return new Response(JSON.stringify(spec), {
      headers: { "Content-Type": "application/json; charset=utf-8", ...DOCS_HEADERS },
    });
  } catch (error) {
    const response = errorResponse(error, requestIdOf(request));
    for (const [name, value] of Object.entries(DOCS_HEADERS))
      response.headers.set(name, value);
    return response;
  }
}
