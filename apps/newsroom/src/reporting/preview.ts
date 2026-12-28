import path from "node:path";
import { APIError } from "payload";
import sharp from "sharp";
import type { ScreenContext } from "../newsroom/screen-models";
import { PUBLICATION_RECIPE } from "../publication-media/recipe";
import { privateReportingDir } from "./paths";

/** Twice the widest tile in a Story's Files. */
const PREVIEW = { width: 480, height: 360 };

/**
 * A small preview of a private image, so a Story's Files can show pictures
 * without sending every original. Read as the signed-in person, so whoever
 * can't see the file can't see its preview; resized for this request only and
 * never written to disk (docs/reporting.md#private-files). Formats this server
 * can't decode (HEIC) answer 415 and the screen shows an icon.
 */
export async function reportingFilePreview(ctx: ScreenContext, id: number): Promise<Response> {
  const found = await ctx.req.payload.find({ collection: "reporting-files", where: { id: { equals: id } }, limit: 1, depth: 0, select: { kind: true, filename: true }, req: ctx.req, overrideAccess: false });
  const file = found.docs[0];
  if (!file?.filename || file.kind !== "image") throw new APIError("There is no preview for this file.", 404);
  const original = path.join(privateReportingDir(), path.basename(file.filename));
  const preview = await sharp(original, { limitInputPixels: PUBLICATION_RECIPE.limitInputPixels })
    .rotate()
    .resize({ ...PREVIEW, fit: "cover", withoutEnlargement: true })
    .webp({ quality: 72 })
    .toBuffer()
    .catch(() => { throw new APIError("This image can't be previewed.", 415); });
  return new Response(new Uint8Array(preview), {
    headers: { "Content-Type": "image/webp", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" }
  });
}
