import { relationId } from "../access/user";
import { portraitUrl, type PortraitDoc } from "../newsroom/portraits";

/** Only a small, locally generated raster thumbnail may be remembered. Never a URL to a private asset. */
export const MAX_REMEMBERED_PORTRAIT_LENGTH = 64 * 1024;
const SIZE = 144; // Twice the login avatar's 72 CSS pixels.
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;

export function parseRememberedPortrait(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= MAX_REMEMBERED_PORTRAIT_LENGTH &&
    /^data:image\/(webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : undefined;
}

/** While still authenticated, copy only the signed-in account's own linked portrait. */
export async function fetchRememberedPortrait(meUrl: string, user: Record<string, unknown>, signal: AbortSignal): Promise<string | undefined> {
  try {
    const person = Number(relationId(user.linkedPerson));
    if (!Number.isSafeInteger(person) || person <= 0 || !meUrl.endsWith("/users/me")) return;
    const api = meUrl.slice(0, -"/users/me".length);
    if (!api.startsWith("/") || api.startsWith("//")) return;
    const options = { credentials: "same-origin", cache: "no-store", redirect: "error", signal } as const;
    const profile = await fetch(`${api}/people/${person}?depth=1&select[portrait]=true`, options);
    if (!profile.ok) return;
    const { portrait } = await profile.json() as { portrait?: PortraitDoc };
    const url = portraitUrl(api, portrait);
    if (!url) return;
    const response = await fetch(url, options);
    if (!response.ok) return;
    const blob = await response.blob();
    if (blob.size > MAX_PREVIEW_BYTES || !/^image\/(webp|png|jpeg|avif|gif)$/.test(blob.type) || signal.aborted) return;
    const bitmap = await createImageBitmap(blob);
    try {
      if (signal.aborted) return;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = SIZE;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const side = Math.min(bitmap.width, bitmap.height);
      ctx.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, SIZE, SIZE);
      return parseRememberedPortrait(canvas.toDataURL("image/webp", 0.8));
    } finally {
      bitmap.close();
    }
  } catch {
    // A missing, inaccessible, or undecodable portrait must not prevent sign-in or remembering the name.
    return undefined;
  }
}
