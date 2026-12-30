// Thin wrapper; logic + contract in src/lib/admin/service.ts (contract v1, d070aa4).
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { adminOperationGet, adminOperationPost } from "../../../../lib/admin/service";
import { runtimeEnv } from "../../../../lib/wills/server/http";

export const prerender = false;
const envOf = (locals: unknown) => ({ ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) });
const run: APIRoute = async ({ request, params, locals }) =>
  (request.method === "POST" ? adminOperationPost : adminOperationGet)(String(params.operationId ?? ""))(request, envOf(locals));
export const GET: APIRoute = run;
export const POST: APIRoute = run;
