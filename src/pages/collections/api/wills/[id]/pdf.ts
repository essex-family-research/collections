// Browser same-domain namespace wrapper (same-domain-collections-namespace):
// reuses the exact legacy handler so behavior cannot diverge (GET + HEAD,
// Range/304/416 handling included).
import type { APIRoute } from "astro";
import { GET as getHandler, HEAD as headHandler } from "../../../../api/wills/[id]/pdf";

export const prerender = false;
export const GET: APIRoute = getHandler;
export const HEAD: APIRoute = headHandler;
