// Thin wrapper; logic + contract in src/lib/admin/service.ts (contract v1, d070aa4).
import type { APIRoute } from "astro";
import { env as workerEnv } from "cloudflare:workers";
import { publicList } from "../../../../lib/admin/service";
import { runtimeEnv } from "../../../../lib/wills/server/http";

export const prerender = false;
const envOf = (locals: unknown) => ({ ...runtimeEnv(locals), ...(workerEnv as Record<string, unknown>) });
const run: APIRoute = async ({ request, locals }) => publicList("WILL")(request, envOf(locals));
export const GET: APIRoute = run;
