"use client";

import { useEffect, useRef, useState } from "react";
import { NEXT_PHOTO_COOKIE, PHOTO_ID } from "./login-photo-cookie";

const BLANK_IMAGE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const NEXT_PHOTO_MAX_AGE = 30 * 24 * 60 * 60;

export type NextLoginPhoto = { id: string; srcSet: string; sizes: string };

/**
 * Once this photograph has arrived, quietly fetch the next visit's into the
 * browser's cache and name it in a cookie, so the next sign-in page can show
 * it at once. Only where the panel shows, never on a data saver, and the
 * cookie is set only after the fetch succeeds.
 */
function warmNext(next: NextLoginPhoto, media: string) {
  if (!PHOTO_ID.test(next.id) || !window.matchMedia(media).matches) return () => {};
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (connection?.saveData) return () => {};
  let cancelled = false;
  const start = () => {
    if (cancelled) return;
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.decoding = "async";
    image.onload = () => {
      if (cancelled) return;
      const secure = window.location.protocol === "https:" ? "; secure" : "";
      document.cookie = `${NEXT_PHOTO_COOKIE}=${next.id}; path=/; max-age=${NEXT_PHOTO_MAX_AGE}; samesite=lax${secure}`;
    };
    // Same candidates and sizes as the picture, so the browser picks the file the next page will ask for.
    image.sizes = next.sizes;
    image.srcset = next.srcSet;
  };
  const idle = window.requestIdleCallback?.(start, { timeout: 4000 });
  const timer = idle === undefined ? window.setTimeout(start, 1000) : undefined;
  return () => {
    cancelled = true;
    if (idle !== undefined) window.cancelIdleCallback?.(idle);
    if (timer !== undefined) window.clearTimeout(timer);
  };
}

/**
 * The photograph, drawn only where `media` matches: the browser requests a
 * picture's source only when its media query does, so a phone never downloads
 * it. It fades in once it has arrived; if it fails, the neutral panel behind it remains.
 */
export function LoginPhoto({ srcSet, sizes, media, next }: { srcSet: string; sizes: string; media: string; next?: NextLoginPhoto }) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  // An error that fired before hydration cannot reach onError.
  useEffect(() => {
    const element = image.current;
    if (element?.complete && element.currentSrc) {
      if (element.naturalWidth === 0) setFailed(true);
      else setLoaded(true);
    }
  }, []);
  useEffect(() => (loaded && next ? warmNext(next, media) : undefined), [loaded, next?.id, media]); // eslint-disable-line react-hooks/exhaustive-deps
  if (failed) return null;
  return <picture>
    <source media={media} srcSet={srcSet} sizes={sizes} />
    <img ref={image} src={BLANK_IMAGE} alt="" referrerPolicy="no-referrer" data-loaded={loaded || undefined}
      onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
  </picture>;
}
