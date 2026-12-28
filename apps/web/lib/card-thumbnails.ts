/**
 * The photos on an article's "Related Stories" and "More by" cards belong to
 * other stories. Google Images indexes an `<img>` file with every page it sits
 * on, so those cards use their own copies of the prepared files, under a path
 * served with `X-Robots-Tag: noindex` (scripts/headers.mts). The story the
 * photo belongs to keeps the indexable file.
 *
 * A thumbnail is a byte-for-byte copy made after the build
 * (scripts/card-thumbnails.mts), so its path maps straight back to its source.
 * No imports: the build scripts load this file directly.
 */
export const CARD_THUMBNAIL_PATH_PREFIX = "/_byline/thumbnails/";
const MEDIA_PATH_PREFIX = "/_byline/media/";

/** No card is wider than the article column, so larger files are never needed. */
export const CARD_THUMBNAIL_MAX_WIDTH = 1920;

export function cardThumbnailPath(mediaPath: string) {
  return mediaPath.replace(MEDIA_PATH_PREFIX, CARD_THUMBNAIL_PATH_PREFIX);
}

export function cardThumbnailSourcePath(thumbnailPath: string) {
  return thumbnailPath.replace(CARD_THUMBNAIL_PATH_PREFIX, MEDIA_PATH_PREFIX);
}

/** A prepared ladder (smallest first) as a card offers it. */
export function cardThumbnailFiles<File extends { publicPath: string; width: number }>(ladder: readonly File[]): File[] {
  const small = ladder.filter((file) => file.width <= CARD_THUMBNAIL_MAX_WIDTH);
  return (small.length > 0 ? small : ladder.slice(0, 1)).map((file) => ({ ...file, publicPath: cardThumbnailPath(file.publicPath) }));
}
