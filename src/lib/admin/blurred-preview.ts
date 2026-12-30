/**
 * Guest blurred Map preview (task 3.11).
 *
 * Serves ONLY a server-generated ~320px strongly blurred derivative, only for
 * a PUBLISHED Map whose public-display rights are EVIDENCED (recorded
 * evidence, never inferred from age/filename). Unknown/restricted rights,
 * unpublished or missing derivative => 404 with no image bytes; the card
 * shows a non-archive placeholder. The original stays member-gated on the
 * separate /api/maps/{id}/image|download routes; this route never reveals
 * the original key or URL, and rechecks publication+rights on every request
 * with Cache-Control: no-store so unpublish/rights withdrawal stops serving
 * immediately.
 *
 * Generation: when the Cloudflare Images binding (`IMAGES`, enabled by the
 * Astro adapter in the build log) is present at runtime, the derivative is
 * generated on the server from the private original (max 320px on BOTH
 * axes, scale-down so tall maps are bounded too, strong blur,
 * WebP) and never cached. Otherwise a pre-generated derivative stored by
 * the ingestion pipeline at the private key below is served. If neither is
 * available the route 404s. Runtime availability of the binding and blur
 * strength are unverified until preview deploy — see docs/admin-api.md.
 */
import { errorResponse, notFound } from "./contracts.ts";
import { filesForRecord, getRecord, type AdminDb, type StoredFile, type StoredRecord } from "./records.ts";
import type { R2Like } from "./uploads.ts";

export function blurredDerivativeKey(mapId: string): string {
  return `maps/${mapId}/blurred-320.webp`;
}
export function blurredEligible(
  record: StoredRecord | null, files?: StoredFile[],
): boolean {
  if (!record || record.kind !== "MAP" || record.status !== "PUBLISHED") return false;
  if (record.downloadRights === "PRIVATE") return false;
  if (record.publicDisplayRights !== "EVIDENCED") return false;
  // EVIDENCED requires recorded evidence, never inferred.
  if (!(typeof record.publicDisplayEvidence === "string" && record.publicDisplayEvidence.trim()))
    return false;
  // When files are known, the source image itself must be rights-allowed.
  if (files && !files.some((f) => f.mimeType.startsWith("image/") && f.rightsStatus === "allowed"))
    return false;
  return true;
}
export interface ImagesBindingLike {
  input: (body: ReadableStream | ArrayBuffer) => {
    transform: (options: Record<string, unknown>) => {
      output: (options: Record<string, unknown>) => Promise<{ response: () => Response }>;
    };
  };
}
export async function blurredPreviewResponse(
  db: AdminDb | null, bucket: R2Like | null, mapId: string, requestId: string,
  images?: ImagesBindingLike | null,
): Promise<Response> {
  const deny = () => errorResponse(notFound("No preview is available for this map."), requestId);
  if (!db || !bucket) return deny();
  let record: StoredRecord | null;
  try { record = await getRecord(db, "MAP", mapId); } catch { return deny(); }
  if (!blurredEligible(record)) return deny();
  let files: StoredFile[];
  try { files = await filesForRecord(db, mapId); } catch { return deny(); }
  if (!blurredEligible(record, files)) return deny();
  if (images && typeof images.input === "function") {
    try {
      const image = files.find((f) => f.mimeType.startsWith("image/") && f.rightsStatus === "allowed");
      const original = image ? await bucket.get(image.r2Key) : null;
      if (original) {
        const result = await images.input(original.body)
          .transform({ width: 320, height: 320, fit: "scale-down", blur: 250 })
          .output({ format: "image/webp", quality: 60 });
        const generated = result.response();
        if (generated.ok) {
          return new Response(generated.body, {
            headers: {
              "Content-Type": "image/webp", "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      }
    } catch { /* fall through to the stored derivative */ }
  }
  let object: Awaited<ReturnType<R2Like["get"]>>;
  try { object = await bucket.get(blurredDerivativeKey(mapId)); } catch { return deny(); }
  if (!object) return deny();
  return new Response(object.body, {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
