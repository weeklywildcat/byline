// Past about this many characters a large headline needs a smaller size to stay
// within three lines. Themes decide where that applies.
const LONG_TITLE_LENGTH = 70;
/** "&rsquo;" and its like; anything longer is an ampersand followed by text. */
const LONGEST_ENTITY = 10;

export function isLongTitle(title: string): boolean {
  return title.length > LONG_TITLE_LENGTH;
}

/** The same for a title in HTML: tags are skipped, and an entity counts as one character. */
export function isLongTitleHtml(html: string): boolean {
  let length = 0;
  for (let index = 0; index < html.length && length <= LONG_TITLE_LENGTH; index += 1) {
    if (html[index] === "<") {
      const end = html.indexOf(">", index);
      if (end === -1) break;
      index = end;
      continue;
    }
    if (html[index] === "&") {
      const entity = html.slice(index, index + LONGEST_ENTITY).indexOf(";");
      if (entity > 0) index += entity;
    }
    length += 1;
  }
  return length > LONG_TITLE_LENGTH;
}
