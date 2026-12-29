import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import {
  decodeCursor,
  searchFingerprint,
} from "../../../lib/wills/server/cursor";
import {
  allowRequest,
  catalogueEnabled,
  clientIp,
  error,
  json,
  requestEnv,
  SEARCH_TTL,
} from "../../../lib/wills/server/http";
import {
  InvalidSearchInput,
  parseSearchInput,
} from "../../../lib/wills/server/input";
import {
  claimIdentityNonce,
  nonceClaimFromDb,
  NonceClaimUnavailable,
  unauthorizedResponse,
  unavailableNonceClaim,
  verifyIdentitySignature,
} from "../../../lib/wills/server/identity";
import { dbFromUrl, search } from "../../../lib/wills/server/repository";

export const prerender = false;
export const GET: APIRoute = async ({ request, locals }) => {
  const start = performance.now();
  let status = 200;
  try {
    const env = { ...requestEnv(locals), ...(workerEnv as unknown as Record<string,string>) };
    // Fail closed first: flag off is 503 before anything else runs.
    if (!catalogueEnabled(env)) {
      status = 503;
      return error("service_unavailable");
    }
    // Guest metadata is closed: a verified member signature is required
    // before input parsing, rate-limit accounting, and any DB lookup.
    // Signature/claims only here, so a guest never touches the database;
    // the single-use nonce claim runs after the rate limit, before search.
    const identity = await verifyIdentitySignature(request, env);
    if (!identity) {
      status = 401;
      return unauthorizedResponse();
    }
    const input = parseSearchInput(new URL(request.url));
    if (!allowRequest(clientIp(request))) {
      status = 429;
      return error("rate_limited");
    }
    const fingerprint = await searchFingerprint(input);
    const cursor = input.cursor
      ? decodeCursor(input.cursor, fingerprint)
      : null;
    // Split reader credential: member views + nonce claim only.
    const url = env.WILLS_READER_DATABASE_URL;
    const db = url ? dbFromUrl(url) : null;
    const claim = db ? nonceClaimFromDb(db) : unavailableNonceClaim();
    let claimed: boolean;
    try {
      claimed = await claimIdentityNonce(identity, claim);
    } catch (cause) {
      if (cause instanceof NonceClaimUnavailable) {
        status = 503;
        return error("service_unavailable");
      }
      throw cause;
    }
    if (!claimed || !db) {
      status = claimed ? 503 : 401;
      return claimed ? error("service_unavailable") : unauthorizedResponse();
    }
    const result = await search(db, input, fingerprint, cursor);
    return json(result, SEARCH_TTL);
  } catch (cause) {
    status = cause instanceof InvalidSearchInput ? 400 : 503;
    return error(status === 400 ? "invalid_request" : "service_unavailable");
  } finally {
    console.info(
      JSON.stringify({
        event: "wills_search",
        status,
        durationMs: Math.round(performance.now() - start),
      }),
    );
  }
};
