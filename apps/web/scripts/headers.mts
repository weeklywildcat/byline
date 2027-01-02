/**
 * Cloudflare Workers static-asset `_headers` rules. Static files bypass the
 * Worker, so this is the only way to set their caching.
 */
export type HeaderRule = { path: string; headers: Record<string, string> };

export const STATIC_HEADER_RULES: HeaderRule[] = [
  // Astro fingerprints generated JS/CSS assets. A changed asset gets a new URL,
  // so browsers can keep an existing one without revalidation.
  { path: "/_astro/*", headers: { "Cache-Control": "public, max-age=31536000, immutable" } },
  // Static JSON is a permanent archive. Never retain an older deployment
  // in the browser or a downstream CDN. The runtime Worker sets its own headers.
  { path: "/_byline/live/*", headers: { "Cache-Control": "no-store" } },
  // Prepared publication media: every path carries its content hash and is
  // never overwritten with other bytes (docs/publication-media.md), so it may
  // be cached for a year and never revalidated.
  { path: "/_byline/media/*", headers: { "Cache-Control": "public, max-age=31556952, immutable" } },
  // Copies of other stories' photos for article cards (lib/card-thumbnails.ts):
  // kept out of image search so a photo is found under its own story only.
  // robots.txt must keep allowing this path, or the header is never seen.
  { path: "/_byline/thumbnails/*", headers: { "Cache-Control": "public, max-age=31556952, immutable", "X-Robots-Tag": "noindex" } }
];

export function buildHeadersFile(rules: HeaderRule[] = STATIC_HEADER_RULES) {
  return rules.map((rule) => `${rule.path}\n${Object.entries(rule.headers).map(([name, value]) => `  ${name}: ${value}`).join("\n")}\n`).join("\n");
}
