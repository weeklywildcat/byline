import type { NoteAnchor } from "../../newsroom/story-notes";

/** How much of the passage is kept on each side of the words. */
const AROUND = 60;
/** Inline things in the text (an embed, a line break) have no words to show. */
const tidy = (text: string) => text.replace(/[\s\uFFFC]+/g, " ");

/**
 * The words a comment is about, inside a little of the passage they were in,
 * for places that don't have the article beside them. A comment on one word
 * says nothing without its sentence. Cut at whole words.
 */
export function wordsInContext(anchor: Pick<NoteAnchor, "before" | "start" | "end" | "quote">): { lead: string; words: string; tail: string } {
  const lead = tidy(anchor.before.slice(0, anchor.start)).trimStart();
  const tail = tidy(anchor.before.slice(anchor.end)).trimEnd();
  return {
    lead: lead.length > AROUND ? `…${lead.slice(-AROUND).replace(/^\S*\s/, "")}` : lead,
    words: tidy(anchor.quote),
    tail: tail.length > AROUND ? `${tail.slice(0, AROUND).replace(/\s\S*$/, "")}…` : tail
  };
}
