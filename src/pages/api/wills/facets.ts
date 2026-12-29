import type { APIRoute } from "astro";
import {
  allowRequest,
  clientIp,
  error,
  FACETS_TTL,
  json,
  publicCatalogueEnabled,
  requestEnv,
} from "../../../lib/wills/server/http";
import { dbFromUrl, facets } from "../../../lib/wills/server/repository";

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
    if (new URL(request.url).search !== "") {
      status = 400;
      return error("invalid_request");
    }
    if (!allowRequest(clientIp(request))) {
      status = 429;
      return error("rate_limited");
    }
    const url = env.WILLS_DATABASE_URL;
    if (!url) {
      status = 503;
      return error("service_unavailable");
    }
    return json(await facets(dbFromUrl(url)), FACETS_TTL);
  } catch {
    status = 503;
    return error("service_unavailable");
  } finally {
    console.info(
      JSON.stringify({
        event: "wills_facets",
        status,
        durationMs: Math.round(performance.now() - start),
      }),
    );
  }
};
