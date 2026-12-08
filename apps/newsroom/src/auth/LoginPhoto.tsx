"use client";

import { useEffect, useRef, useState } from "react";

const BLANK_IMAGE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

/**
 * The photograph, drawn only where `media` matches: the browser requests a
 * picture's source only when its media query does, so a phone never downloads
 * it. It fades in once it has arrived; if it fails, the neutral panel behind it remains.
 */
export function LoginPhoto({ srcSet, sizes, media }: { srcSet: string; sizes: string; media: string }) {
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
  if (failed) return null;
  return <picture>
    <source media={media} srcSet={srcSet} sizes={sizes} />
    <img ref={image} src={BLANK_IMAGE} alt="" referrerPolicy="no-referrer" data-loaded={loaded || undefined}
      onLoad={() => setLoaded(true)} onError={() => setFailed(true)} />
  </picture>;
}
