import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import {
  allowRequest,
  catalogueEnabled,
  clientIp,
  error,
  FACETS_TTL,
  json,
  requestEnv,
} from "../../../lib/wills/server/http";
import { requireMember } from "../../../lib/wills/server/identity";
import { dbFromUrl, facets } from "../../../lib/wills/server/repository";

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
    // Guest metadata is closed: a verified member identity is required
    // before validation, rate-limit accounting, and any DB lookup.
    const identity = await requireMember(request, env);
    if (identity instanceof Response) {
      status = identity.status;
      return identity;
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
