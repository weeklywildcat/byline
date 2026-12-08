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

function responsivePhoto(image: URL, width: number, height: number, name: string, photographer: URL, credit: URL): LoginPhoto {
  // Keep Unsplash's attribution/ixid query parameters, including when a response
  // only supplies a regular URL. Width, format and quality are our own choices.
  image.searchParams.delete("fm");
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
  const sizes = `max(50vw, ${(100 * width / height).toFixed(2)}vh)`;
  return { srcSet, sizes, name: name.trim(), photographer: referral(photographer), photo: referral(credit) };
}

// A manually selected, freely licensed Unsplash photograph, independent of the
// random-photo API. Source: https://unsplash.com/photos/4qKVQYOluDk
// Native dimensions verified against the CDN (4032 × 2268).
const fallback = responsivePhoto(
  new URL("https://images.unsplash.com/photo-1476041178066-aa562074def7?ixid=NHwxMjA3fDA%3D&ixlib=rb-4.1.0"),
  4032, 2268, "Yoshi Takekawa", new URL("https://unsplash.com/@lifeasyoshi"),
  new URL("https://unsplash.com/photos/4qKVQYOluDk"),
);

function parsePhoto(value: unknown, key: string): LoginPhoto | null {
  if (!value || typeof value !== "object") return null;
  const photo = value as {
    width?: number; height?: number; urls?: { raw?: unknown; regular?: unknown };
    user?: { name?: unknown; username?: unknown; links?: { html?: unknown } }; links?: { html?: unknown };
  };
  const { width, height } = photo;
  if (typeof width !== "number" || typeof height !== "number" ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
      width <= height || width < 2400 || height < 1600) return null;
  const image = trustedUrl(photo.urls?.raw, "images.unsplash.com") ?? trustedUrl(photo.urls?.regular, "images.unsplash.com");
  const name = photo.user?.name;
  const username = photo.user?.username;
  const profile = trustedUrl(photo.user?.links?.html, "unsplash.com");
  // Current API links use /@name, but older responses may use /name.
  const photographer = profile?.pathname.startsWith("/@") ? profile :
    typeof username === "string" && /^[A-Za-z0-9_-]+$/.test(username) &&
    profile?.pathname === `/${username}` ? new URL(`https://unsplash.com/@${username}`) : null;
  const credit = trustedUrl(photo.links?.html, "unsplash.com");
  if (!image || !photographer || !credit ||
      !credit.pathname.startsWith("/photos/") || typeof name !== "string" || !name.trim() || name.length > 160) return null;
  const result = responsivePhoto(image, width, height, name, photographer, credit);
  return Object.values(result).some(part => part.includes(key) || part.includes(encodeURIComponent(key))) ? null : result;
}

/** Return a cached or fallback photo immediately; Next schedules rotation after the response. */
export function loginPhoto(schedule: (refresh: () => Promise<void>) => void): LoginPhoto | undefined {
  if (process.env.BYLINE_LOGIN_PHOTOS === "off") return;
  const key = process.env.BYLINE_UNSPLASH_ACCESS_KEY?.trim();
  if (!key) return fallback;
  if (Date.now() >= refreshAt && !pending) {
    // Reserve the refresh before scheduling so simultaneous renders share it.
    refreshAt = Date.now() + retry;
    schedule(async () => {
      pending = refreshPool(key);
      try { await pending; } finally { pending = undefined; }
    });
  }
  return pool[Math.floor(Math.random() * pool.length)] ?? fallback;
}

async function refreshPool(key: string) {
  try {
    const response = await fetch("https://api.unsplash.com/photos/random?query=scenic%20landscape&orientation=landscape&content_filter=high&count=12", {
      headers: { Authorization: `Client-ID ${key}`, "Accept-Version": "v1" },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(2500),
    });
    if (!response.ok) {
      // Log only the status, never the request, response body or access key.
      console.warn(`[byline] Unsplash login photo refresh returned HTTP ${response.status}.`);
      refreshAt = Date.now() + retry;
      return;
    }
    const data: unknown = await response.json();
    const next = Array.isArray(data)
      ? data.slice(0, 12).map(value => parsePhoto(value, key)).filter(photo => photo !== null)
      : [];
    if (next.length) {
      pool = next;
      refreshAt = Date.now() + ttl;
    } else {
      // An empty or entirely rejected batch must not erase known-good photos.
      console.warn("[byline] Unsplash login photo refresh returned no usable photographs.");
      refreshAt = Date.now() + retry;
    }
  } catch {
    console.warn("[byline] Unsplash login photo refresh failed.");
    refreshAt = Date.now() + retry;
  }
}
