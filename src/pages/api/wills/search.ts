import type { APIRoute } from "astro";
import {
  decodeCursor,
  searchFingerprint,
} from "../../../lib/wills/server/cursor";
import {
  allowRequest,
  clientIp,
  error,
  json,
  publicCatalogueEnabled,
  requestEnv,
  SEARCH_TTL,
} from "../../../lib/wills/server/http";
import {
  InvalidSearchInput,
  parseSearchInput,
} from "../../../lib/wills/server/input";
import { dbFromUrl, search } from "../../../lib/wills/server/repository";

export const prerender = false;
export const GET: APIRoute = async ({ request, locals }) => {
  const start = performance.now();
  let status = 200;
  try {
    const env = requestEnv(locals);
    if (!publicCatalogueEnabled(env)) {
      status = 503;
      return error("service_unavailable");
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
    const url = env.WILLS_DATABASE_URL;
    if (!url) {
      status = 503;
      return error("service_unavailable");
    }
    const result = await search(dbFromUrl(url), input, fingerprint, cursor);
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
