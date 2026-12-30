// Thin wrapper; Admin gate + contract in src/lib/api-docs/docs.ts.
// The spec is imported from src (never public/), so it is not a static asset.
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import spec from "../../../lib/api-docs/openapi.json";
import { docsSpecResponse } from "../../../lib/api-docs/docs";
import { runtimeEnv } from "../../../lib/wills/server/http";

export const prerender = false;
export const GET: APIRoute = async ({ request, locals }) =>
  docsSpecResponse(request, { ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) }, spec);
