import { joinHunks, tokenHunks, tokenParts, type WordPart, wordDiff } from "./diff";
import { mergePassage } from "./merge";
import { tokenWords, toPassage, withTokens, type Passage, type SerializedNode, type Token, spotText, tokenStarts } from "./model";

/**
 * A suggested change (docs/collaborative-writing.md#suggesting): a run of
 * passages as they were, and as they would be. One changed phrase, a changed
 * heading level, a new paragraph, a split and a deletion all have this shape,
 * so one rule places them all:
 *
 * - it is about the passages it was made on, found by id, never about text
 *   that merely looks alike;
 * - words changed elsewhere in the passage since don't matter; words changed
 *   where it applies make it a conflict.
 */
export type SuggestionKind = "insert" | "delete" | "replace" | "format" | "passage";

export type SuggestionContent = {
  kind: SuggestionKind;
  /** The passages it changes, as they were. Empty for a new passage. */
  base: SerializedNode[];
  /** The same passages with only this change made. Empty for a deletion. */
  proposed: SerializedNode[];
};

/** Where it applies: the changed passages' ids, and for a new passage the one it follows (null: the start). */
export type SuggestionPlace = { passages: string[]; after: string | null };

export type PlacedPassage = { id: string; passage: Passage };

export type Placement =
  | { ok: true; index: number; remove: number; insert: Passage[] }
  | { ok: false; reason: "missing" | "edited" | "blocks" };

/** Every kind of passage words can be suggested in. Byline blocks are changed in Writing. */
export const isTextPassage = (passage: Passage) => passage.kind === "text";

/** One passage's edits as separate suggestions, one per phrase, so each can be accepted alone. */
export function splitChange(base: Passage, proposed: Passage): SuggestionContent[] {
  if (base.key === proposed.key) return [];
  const changes: SuggestionContent[] = [];
  const shape = base.type !== proposed.type || JSON.stringify(base.attrs) !== JSON.stringify(proposed.attrs);
  if (shape) changes.push({ kind: "passage", base: [base.node], proposed: [withTokens(base, base.tokens, { type: proposed.type, attrs: proposed.attrs }).node] });
  // A list and a paragraph hold their words differently; the change of kind carries them.
  if (shape && (base.type === "list") !== (proposed.type === "list")) return [{ kind: "passage", base: [base.node], proposed: [proposed.node] }];
  for (const hunk of joinHunks(tokenHunks(base.tokens, proposed.tokens), base.tokens)) {
    const was = base.tokens.slice(hunk.start, hunk.end);
    const now = proposed.tokens.slice(hunk.from, hunk.to);
    const tokens = [...base.tokens.slice(0, hunk.start), ...now, ...base.tokens.slice(hunk.end)];
    changes.push({ kind: kindOf(was, now), base: [base.node], proposed: [withTokens(base, tokens).node] });
  }
  return changes;
}

function kindOf(was: readonly Token[], now: readonly Token[]): SuggestionKind {
  if (!was.length) return "insert";
  if (!now.length) return "delete";
  return was.length === now.length && was.every((token, index) => tokenWords(token) === tokenWords(now[index]!)) ? "format" : "replace";
}

export function kindOfChange(base: readonly Passage[], proposed: readonly Passage[]): SuggestionKind {
  if (!base.length) return "insert";
  if (!proposed.length) return "delete";
  return "passage";
}

/** Find where a suggestion applies in the draft as it is now, or say why it can't. */
export function placeSuggestion(draft: readonly PlacedPassage[], place: SuggestionPlace, content: Pick<SuggestionContent, "base" | "proposed">): Placement {
  const base = content.base.map(toPassage);
  const proposed = content.proposed.map(toPassage);
  if (![...base, ...proposed].every(isTextPassage)) return { ok: false, reason: "blocks" };
  if (!base.length) {
    if (place.after === null) return { ok: true, index: 0, remove: 0, insert: proposed };
    const at = draft.findIndex((entry) => entry.id === place.after);
    return at === -1 ? { ok: false, reason: "missing" } : { ok: true, index: at + 1, remove: 0, insert: proposed };
  }
  const index = draft.findIndex((entry) => entry.id === place.passages[0]);
  if (index === -1 || place.passages.length !== base.length) return { ok: false, reason: "missing" };
  const current = draft.slice(index, index + base.length);
  if (current.length !== base.length || current.some((entry, at) => entry.id !== place.passages[at])) return { ok: false, reason: "missing" };
  if (base.length === 1 && proposed.length === 1) {
    const merged = mergePassage(base[0]!, current[0]!.passage, proposed[0]!);
    return merged ? { ok: true, index, remove: 1, insert: [merged] } : { ok: false, reason: "edited" };
  }
  // Splitting, joining and deleting passages need them exactly as they were.
  if (current.some((entry, at) => entry.passage.key !== base[at]!.key)) return { ok: false, reason: "edited" };
  return { ok: true, index, remove: base.length, insert: proposed };
}

/**
 * Point a suggestion at the same passages in a replaced document (a restored
 * version, writing together turned back on), where ids are new. Only passages
 * that read exactly as they did, once, count; anything else is a conflict.
 */
export function relocate(draft: readonly PlacedPassage[], content: Pick<SuggestionContent, "base">, after: SerializedNode | null): SuggestionPlace | null {
  const find = (key: string) => draft.map((entry, index) => ({ entry, index })).filter(({ entry }) => entry.passage.key === key);
  if (!content.base.length) {
    if (!after) return { passages: [], after: null };
    const matches = find(toPassage(after).key);
    return matches.length === 1 ? { passages: [], after: matches[0]!.entry.id } : null;
  }
  const keys = content.base.map((node) => toPassage(node).key);
  const starts = find(keys[0]!).filter(({ index }) => keys.every((key, at) => draft[index + at]?.passage.key === key));
  return starts.length === 1 ? { passages: keys.map((_key, at) => draft[starts[0]!.index + at]!.id), after: null } : null;
}

/** What the suggestion changes, in words, with a little of what surrounds it. */
export function suggestionParts(content: Pick<SuggestionContent, "base" | "proposed">, context = 6): WordPart[] {
  const base = content.base.map(toPassage);
  const proposed = content.proposed.map(toPassage);
  if (base.length === 1 && proposed.length === 1) return trimContext(tokenParts(base[0]!.tokens, proposed[0]!.tokens), context);
  return [
    ...base.flatMap((entry, index): WordPart[] => [{ text: `${index ? "\n" : ""}${entry.text}`, change: "removed" }]),
    ...proposed.flatMap((entry, index): WordPart[] => [{ text: `${index || base.length ? "\n" : ""}${entry.text}`, change: "added" }])
  ];
}

function trimContext(parts: WordPart[], words: number): WordPart[] {
  return parts.map((part, index) => {
    if (part.change !== "same") return part;
    const list = part.text.match(/\S+\s*|\s+/g) ?? [];
    if (list.length <= words * 2) return part;
    const head = index === 0 ? "" : list.slice(0, words).join("");
    const tail = index === parts.length - 1 ? "" : list.slice(-words).join("");
    return { ...part, text: `${head}${head && tail ? "… " : ""}${!head && tail ? "… " : ""}${tail}${!tail ? "…" : ""}` };
  });
}

/** Where a quoted phrase is now: character offsets carried from the passage as it was to the passage as it is. */
export function mapRange(before: string, after: string, range: { start: number; end: number }, diff: (a: string, b: string) => Array<{ text: string; change: "same" | "added" | "removed" }>): { start: number; end: number; intact: boolean } | null {
  let a = 0;
  let b = 0;
  let start: number | null = null;
  let end = 0;
  let kept = 0;
  let inserted = 0;
  for (const part of diff(before, after)) {
    const length = part.text.length;
    if (part.change === "added") {
      if (start !== null && a < range.end) inserted += length;
      b += length;
      continue;
    }
    const from = Math.max(range.start, a);
    const to = Math.min(range.end, a + length);
    if (part.change === "same") {
      if (to > from) {
        start ??= b + from - a;
        end = b + to - a;
        kept += to - from;
      }
      b += length;
    }
    a += length;
  }
  return start === null || kept === 0 ? null : { start, end, intact: kept === range.end - range.start && inserted === 0 };
}

/** Where a suggestion touches a passage as it reads now: what it takes out, and the word it adds something beside. */
export function suggestionRanges(content: Pick<SuggestionContent, "base" | "proposed">, index: number, current: string): Array<{ start: number; end: number; change: "removed" | "changed" }> {
  const base = content.base[index] && toPassage(content.base[index]!);
  if (!base || base.kind !== "text") return [];
  const before = spotText(base);
  const { starts } = tokenStarts(base.tokens);
  const proposed = content.base.length === 1 && content.proposed.length === 1 ? toPassage(content.proposed[0]!) : null;
  const hunks = proposed ? tokenHunks(base.tokens, proposed.tokens) : [{ start: 0, end: base.tokens.length, from: 0, to: 0 }];
  // A change of shape alone (a paragraph into a heading) is about the whole passage.
  const spans = hunks.length ? hunks : [{ start: 0, end: base.tokens.length, from: 0, to: base.tokens.length }];
  return spans.flatMap((hunk) => {
    const words = (from: number, to: number) => base.tokens.slice(from, to).map((token) => token.text).join("");
    const kept = proposed && hunk.end > hunk.start && words(hunk.start, hunk.end) === proposed.tokens.slice(hunk.from, hunk.to).map((token) => token.text).join("");
    let [start, end] = [starts[hunk.start]!, starts[hunk.end]!];
    const change = end > start && !kept ? "removed" as const : "changed" as const;
    if (end === start) {
      // Nothing is taken out: mark the word it goes beside.
      const left = before.slice(0, start).match(/[^\s\uFFFC]+\s*$/);
      const right = before.slice(end).match(/^\s*[^\s\uFFFC]+/);
      if (left) { start -= left[0].length; end = start + left[0].trimEnd().length; } else if (right) end += right[0].length;
    }
    const at = mapRange(before, current, { start, end }, wordDiff);
    return at ? [{ start: at.start, end: at.end, change }] : [];
  });
}
