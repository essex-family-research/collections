// Docs sign-in exchange: GET is the public bootstrap page that reads the
// platform-minted ticket from the URL fragment; POST converts it to the
// docs cookie. Logic + contract in src/lib/api-docs/docs.ts.
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { docsExchangePageResponse, docsExchangeResponse } from "../../../lib/api-docs/docs";
import { runtimeEnv } from "../../../lib/wills/server/http";

export const prerender = false;

export const GET: APIRoute = async () => docsExchangePageResponse();

export const POST: APIRoute = async ({ request, locals }) =>
  docsExchangeResponse(request, { ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) });
