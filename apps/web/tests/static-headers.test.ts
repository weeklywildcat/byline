import { describe, expect, it } from "vitest";
import { CARD_THUMBNAIL_PATH_PREFIX } from "@/lib/card-thumbnails";
import { buildHeadersFile, STATIC_HEADER_RULES } from "@/scripts/headers.mts";
import robots from "@/views/robots";

describe("_headers generation", () => {
  it("caches fingerprinted assets immutably while keeping live coverage JSON uncacheable", () => {
    expect(buildHeadersFile()).toBe(
      "/_astro/*\n  Cache-Control: public, max-age=31536000, immutable\n\n" +
      "/_byline/live/*\n  Cache-Control: no-store\n\n" +
      "/_byline/media/*\n  Cache-Control: public, max-age=31556952, immutable\n\n" +
      "/_byline/thumbnails/*\n  Cache-Control: public, max-age=31556952, immutable\n  X-Robots-Tag: noindex\n"
    );
  });

  it("keeps only card thumbnails out of search, never a story's own files", () => {
    const hidden = STATIC_HEADER_RULES.filter((rule) => "X-Robots-Tag" in rule.headers).map((rule) => rule.path);
    expect(hidden).toEqual([`${CARD_THUMBNAIL_PATH_PREFIX}*`]);
    expect("/_byline/media/images/ab/photo.webp".startsWith(CARD_THUMBNAIL_PATH_PREFIX)).toBe(false);
    // Google has to be able to fetch a thumbnail to see that header.
    const rules = robots().rules;
    for (const rule of Array.isArray(rules) ? rules : [rules]) {
      for (const path of [rule.disallow ?? []].flat()) expect(CARD_THUMBNAIL_PATH_PREFIX.startsWith(path)).toBe(false);
    }
  });
});
