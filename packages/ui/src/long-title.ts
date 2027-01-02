// Past about this many characters a large headline needs a smaller size to stay
// within three lines. Themes decide where that applies.
const LONG_TITLE_LENGTH = 70;

export function isLongTitle(title: string): boolean {
  return title.length > LONG_TITLE_LENGTH;
}

/** The same for a title in HTML: tags dropped, an entity counted as one character. */
export function isLongTitleHtml(html: string): boolean {
  return isLongTitle(html.replace(/<[^>]*>/g, "").replace(/&[^;\s]+;/g, "-"));
}
