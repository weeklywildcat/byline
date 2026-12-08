export type LoginPhoto = { srcSet: string; sizes: string; name: string; photographer: string; photo: string };

const retry = 15 * 60_000;
const ttl = 12 * 60 * 60_000;
// A tall, cover-fitted panel can need far more pixels than its CSS width.
// Offer bounded choices instead of sending an original-sized asset to everyone.
const photoWidths = [1280, 1920, 2560, 3200, 3840, 5120];
let pool: LoginPhoto[] = [];
let refreshAt = 0;
let pending: Promise<void> | undefined;

function trustedUrl(value: unknown, hostname: string) {
  if (typeof value !== "string" || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.origin === `https://${hostname}` && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function referral(url: URL) {
  url.search = "";
  url.hash = "";
  url.searchParams.set("utm_source", "weekly_wildcat_cms");
  url.searchParams.set("utm_medium", "referral");
  return url.href;
}

function parsePhoto(value: unknown, key: string): LoginPhoto | null {
  if (!value || typeof value !== "object") return null;
  const photo = value as {
    width?: number; height?: number; urls?: { raw?: unknown };
    user?: { name?: unknown; links?: { html?: unknown } }; links?: { html?: unknown };
  };
  const { width, height } = photo;
  if (typeof width !== "number" || typeof height !== "number" ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= height || width < 2400 || height < 1600) return null;
  const image = trustedUrl(photo.urls?.raw, "images.unsplash.com");
  const name = photo.user?.name;
  const photographer = trustedUrl(photo.user?.links?.html, "unsplash.com");
  const credit = trustedUrl(photo.links?.html, "unsplash.com");
  if (!image || !photographer || !credit || !photographer.pathname.startsWith("/@") ||
      !credit.pathname.startsWith("/photos/") || typeof name !== "string" || !name.trim() || name.length > 160) return null;
  // Keep Unsplash's attribution/ixid query parameters. The raw URL avoids
  // the regular preset's 1080px width and fixed JPEG format.
  image.searchParams.set("auto", "format");
  image.searchParams.set("fit", "max");
  image.searchParams.set("q", "90");
  const maxWidth = Math.min(width, photoWidths[photoWidths.length - 1]!);
  const widths = [...photoWidths.filter(candidate => candidate < maxWidth), maxWidth];
  const srcSet = widths.map(candidate => {
    image.searchParams.set("w", String(candidate));
    return `${image.href} ${candidate}w`;
  }).join(", ");
  // object-fit: cover scales by the larger dimension, not just panel width.
  // The viewport-based sizes expression approximates that scale before layout.
  const sizes = `max(50vw, ${(100 * width / height).toFixed(2)}vh)`;
  const result = { srcSet, sizes, name: name.trim(), photographer: referral(photographer), photo: referral(credit) };
  return Object.values(result).some(part => part.includes(key) || part.includes(encodeURIComponent(key))) ? null : result;
}

/** This returns immediately from the pool; Next schedules refresh after the response. */
export function loginPhoto(schedule: (refresh: () => Promise<void>) => void): LoginPhoto | undefined {
  const key = process.env.BYLINE_UNSPLASH_ACCESS_KEY?.trim();
  if (!key) return;
  if (Date.now() >= refreshAt && !pending) {
    // Reserve the refresh before scheduling so simultaneous renders share it.
    refreshAt = Date.now() + retry;
    schedule(async () => {
      pending = refreshPool(key);
      try { await pending; } finally { pending = undefined; }
    });
  }
  return pool[Math.floor(Math.random() * pool.length)];
}

async function refreshPool(key: string) {
  try {
    const response = await fetch("https://api.unsplash.com/photos/random?query=scenic%20landscape&orientation=landscape&content_filter=high&count=12", {
      headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) throw new Error();
    const data: unknown = await response.json();
    pool = Array.isArray(data)
      ? data.slice(0, 12).map(value => parsePhoto(value, key)).filter(photo => photo !== null)
      : [];
    refreshAt = Date.now() + (pool.length ? ttl : retry);
  } catch {
    pool = [];
    refreshAt = Date.now() + retry;
  }
}
