import { alignPassages, similarity, tokenHunks } from "./diff";
import { mergePassage } from "./merge";
import { stable, tokenKey, toPassage, withTokens, type Passage, type SerializedNode, type Token } from "./model";
import { placeSuggestion, splitChange, type PlacedPassage, type SuggestionPlace } from "./suggest";

/**
 * Suggesting works on a private copy of the draft
 * (docs/collaborative-writing.md#suggesting). These functions say what the
 * copy changes, carry those changes onto the draft as it moves on, and say
 * what to strike through and underline. Pure: no editor, no document.
 */
export type ProposedChange = SuggestionPlace & { base: SerializedNode[]; proposed: SerializedNode[] };
/** A passage of the copy, and the draft's passage it continues (null: new). */
export type CopiedPassage = { id: string | null; passage: Passage };

const words = (tokens: readonly Token[]) => tokens.map((token) => token.text).join("");
const empty = (passage: Passage) => passage.kind === "text" && !passage.text.trim() && passage.tokens.every((token) => token.atom === null || /"type":"(?:linebreak|tab)"/.test(token.atom));

/** Pairs in the same order on both sides, keeping as many as possible. */
function inOrder(pairs: Array<[number, number]>): Array<[number, number]> {
  const best: number[] = [];
  const previous: number[] = [];
  let end = -1;
  pairs.forEach(([, y], index) => {
    best[index] = 1;
    previous[index] = -1;
    for (let other = 0; other < index; other += 1) if (pairs[other]![1] < y && best[other]! + 1 > best[index]!) { best[index] = best[other]! + 1; previous[index] = other; }
    if (end === -1 || best[index]! > best[end]!) end = index;
  });
  const kept: Array<[number, number]> = [];
  for (let index = end; index !== -1; index = previous[index]!) kept.unshift(pairs[index]!);
  return kept;
}

/** Which passage of the draft each passage of the copy is, as [draft index, copy index] in reading order. */
export function pairCopy(base: readonly PlacedPassage[], copy: readonly CopiedPassage[]): Array<[number, number]> {
  const at = new Map(copy.flatMap((entry, index) => (entry.id === null ? [] : [[entry.id, index] as const])));
  const known = inOrder(base.flatMap((entry, index): Array<[number, number]> => (at.has(entry.id) ? [[index, at.get(entry.id)!]] : [])));
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  // A paragraph made into a heading is a new node in the editor, but still that paragraph.
  for (const [x, y] of [...known, [base.length, copy.length] as [number, number]]) {
    if (x > i && y > j) for (const [a, b] of alignPassages(base.slice(i, x).map((entry) => entry.passage), copy.slice(j, y).map((entry) => entry.passage))) pairs.push([i + a, j + b]);
    if (x < base.length) pairs.push([x, y]);
    i = x + 1;
    j = y + 1;
  }
  return pairs;
}

/** Formatting the draft doesn't use (a pasted color) is never part of a suggestion. */
function plainStyle(passage: Passage, base: Passage | null): Passage {
  const known = new Set((base?.tokens ?? []).map((token) => token.style));
  if (passage.kind !== "text" || passage.tokens.every((token) => !token.style || known.has(token.style))) return passage;
  return withTokens(passage, passage.tokens.map((token) => (known.has(token.style) ? token : { ...token, style: "" })));
}

/** Everything the copy changes, as separate suggestions in reading order. */
export function changesIn(base: readonly PlacedPassage[], copy: readonly CopiedPassage[]): ProposedChange[] {
  const changes: ProposedChange[] = [];
  // Clearing a passage removes it; nobody suggests an empty line.
  const pairs = pairCopy(base, copy).filter(([x, y]) => !(empty(copy[y]!.passage) && !empty(base[x]!.passage)));
  let i = 0;
  let j = 0;
  let last: [number, number] | null = null;
  for (const pair of [...pairs, [base.length, copy.length] as [number, number]]) {
    const [x, y] = pair;
    const gone = base.slice(i, x).filter((entry) => entry.passage.kind === "text");
    const added = copy.slice(j, y).map((entry) => entry.passage).filter((entry) => entry.kind === "text" && !empty(entry)).map((entry) => plainStyle(entry, null));
    let whole = false;
    if (last) {
      const from = base[last[0]]!;
      const to = plainStyle(copy[last[1]]!.passage, from.passage);
      const text = from.passage.kind === "text" && to.kind === "text";
      const hunks = text ? tokenHunks(from.passage.tokens, to.tokens) : [];
      const cut = hunks.map((hunk) => words(from.passage.tokens.slice(hunk.start, hunk.end))).join(" ").trim();
      const grown = hunks.map((hunk) => words(to.tokens.slice(hunk.from, hunk.to))).join(" ").trim();
      // A passage split in two, or two joined, is one change: half of it would lose or repeat words.
      if (added.length && !gone.length && cut && similarity(cut, added.map((entry) => entry.text).join(" ")) >= 0.5) {
        changes.push({ passages: [from.id], after: null, base: [from.passage.node], proposed: [...(empty(to) ? [] : [to.node]), ...added.map((entry) => entry.node)] });
        whole = true;
      } else if (gone.length && x - i === gone.length && !added.length && grown && similarity(grown, gone.map((entry) => entry.passage.text).join(" ")) >= 0.5) {
        changes.push({ passages: [from.id, ...gone.map((entry) => entry.id)], after: null, base: [from.passage.node, ...gone.map((entry) => entry.passage.node)], proposed: [to.node] });
        whole = true;
      } else if (text) {
        for (const change of splitChange(from.passage, to)) changes.push({ passages: [from.id], after: null, base: change.base, proposed: change.proposed });
      }
    }
    if (!whole) {
      if (added.length) changes.push({ passages: [], after: last ? base[last[0]]!.id : null, base: [], proposed: added.map((entry) => entry.node) });
      for (const entry of gone) changes.push({ passages: [entry.id], after: null, base: [entry.passage.node], proposed: [] });
    }
    last = pair;
    i = x + 1;
    j = y + 1;
  }
  return changes;
}

/** Is this change part of the draft already (someone accepted it, or made it too)? `before` is the draft the change was made on. */
export function alreadyMade(before: readonly PlacedPassage[], now: readonly PlacedPassage[], change: ProposedChange): boolean {
  const wanted = change.proposed.map((node) => toPassage(node).key);
  const says = (start: number) => wanted.length > 0 && wanted.every((key, index) => now[start + index]?.passage.key === key);
  if (!change.base.length) {
    const known = new Set(before.map((entry) => entry.id));
    for (let index = change.after === null ? 0 : now.findIndex((entry) => entry.id === change.after) + 1; index < now.length && !known.has(now[index]!.id); index += 1) if (says(index)) return true;
    return false;
  }
  if (!wanted.length) return change.passages.every((id) => !now.some((entry) => entry.id === id)) && change.passages.every((id) => before.some((entry) => entry.id === id));
  const at = now.findIndex((entry) => entry.id === change.passages[0]);
  if (at === -1) return false;
  if (change.base.length !== 1 || wanted.length !== 1) return says(at);
  const base = toPassage(change.base[0]!);
  const current = now[at]!.passage;
  const proposed = toPassage(change.proposed[0]!);
  if (current.key === base.key || current.type !== proposed.type || stable(current.attrs) !== stable(proposed.attrs)) return false;
  if (mergePassage(base, current, proposed)?.key === current.key) return true;
  // The words are there, with more typed right beside them.
  const since = tokenHunks(base.tokens, current.tokens);
  return tokenHunks(base.tokens, proposed.tokens).every((hunk) => since.some((other) => other.start <= hunk.start && other.end >= hunk.end
    && within(proposed.tokens.slice(hunk.from, hunk.to), current.tokens.slice(other.from, other.to), base.tokens.slice(hunk.start, hunk.end))));
}

function within(added: readonly Token[], now: readonly Token[], removed: readonly Token[]): boolean {
  const holds = (part: readonly Token[]) => now.some((_token, at) => part.every((token, index) => now[at + index] !== undefined && tokenKey(now[at + index]!) === tokenKey(token)));
  return added.length ? holds(added) : !holds(removed);
}

export type PlacedCopy = Array<{ id: string | null; from: number | null; passage: Passage }>;
export type PlaceOutcome = { ok: true } | { ok: false; reason: "missing" | "edited" | "blocks" };

/** Put changes on a draft, in order. Each that still applies does; the rest say why and change nothing. */
export function placeChanges(draft: readonly PlacedPassage[], changes: ReadonlyArray<ProposedChange | null>): { copy: PlacedCopy; outcomes: PlaceOutcome[] } {
  let working = draft.map((entry, from) => ({ id: entry.id, from: from as number | null, passage: entry.passage, added: false }));
  /** What came before each passage these changes removed, for new ones that were to follow it. */
  const removed = new Map<string, string | null>();
  const anchored = (change: ProposedChange): ProposedChange => {
    let { after } = change;
    while (after !== null && removed.has(after)) after = removed.get(after)!;
    return after === change.after ? change : { ...change, after };
  };
  const outcomes = changes.map((change, number): PlaceOutcome => {
    const spot = change ? placeSuggestion(working, anchored(change), change) : { ok: false as const, reason: "missing" as const };
    if (!spot.ok) return { ok: false, reason: spot.reason };
    // New passages in the same place go in the order they were suggested.
    let at = spot.index;
    if (!spot.remove) while (working[at]?.added) at += 1;
    const replaced = working.slice(at, at + spot.remove);
    // The first passage keeps its place in the document; a split's other half is new.
    const next = spot.insert.map((passage, index) => (replaced[index] ? { ...replaced[index]!, passage } : { id: `new:${number}:${index}`, from: null, passage, added: true }));
    for (const entry of replaced.slice(next.length)) removed.set(entry.id, working[at - 1 + next.length]?.id ?? null);
    working = [...working.slice(0, at), ...next, ...working.slice(at + spot.remove)];
    return { ok: true };
  });
  return { copy: working.map(({ id, from, passage, added }) => ({ id: added ? null : id, from, passage })), outcomes };
}

/* ----------------------------------------------------------------------- drawing */

/** Words to strike through, before a token of the copy (and `inside` that many characters of it). */
export type StruckText = { before: number; inside: number; runs: Array<{ text: string; format: number }> };
/** Characters of the copy's tokens that are new, or look different. */
export type MarkedText = { token: number; start: number; end: number; change: "added" | "formatted" };

function runsOf(tokens: readonly Token[]): StruckText["runs"] {
  const runs: StruckText["runs"] = [];
  tokens.forEach((token) => {
    const text = token.item !== null || token.text === "\n" ? "↵ " : token.text;
    const last = runs.at(-1);
    if (last && last.format === token.format) last.text += text;
    else if (text) runs.push({ text, format: token.format });
  });
  return runs;
}

const halves = (text: string, at: number) => at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]!) && /[\uDC00-\uDFFF]/.test(text[at]!);

/** What to strike through and underline to show how a passage of the copy differs from the draft's. */
export function marksBetween(base: Passage, copy: Passage): { struck: StruckText[]; marked: MarkedText[] } {
  const struck: StruckText[] = [];
  const marked: MarkedText[] = [];
  for (const hunk of tokenHunks(base.tokens, copy.tokens)) {
    const was = base.tokens.slice(hunk.start, hunk.end);
    const now = copy.tokens.slice(hunk.from, hunk.to);
    const [a, b] = [was[0], now[0]];
    // Letters added to or taken from a word mark only those letters.
    if (was.length === 1 && now.length === 1 && a!.atom === null && b!.atom === null && a!.item === null && b!.item === null && a!.format === b!.format && a!.link === b!.link && a!.text !== b!.text) {
      const [long, short] = a!.text.length > b!.text.length ? [a!.text, b!.text] : [b!.text, a!.text];
      let head = 0;
      while (head < short.length && short[head] === long[head]) head += 1;
      const tail = short.length - head;
      if (long.endsWith(short.slice(head)) && !halves(long, head) && !halves(long, long.length - tail)) {
        if (long === a!.text) struck.push({ before: hunk.from, inside: head, runs: runsOf([{ ...a!, text: long.slice(head, long.length - tail) }]) });
        else marked.push({ token: hunk.from, start: head, end: long.length - tail, change: "added" });
        continue;
      }
    }
    if (was.length === now.length && was.every((token, index) => token.text === now[index]!.text && token.atom === now[index]!.atom && token.item === now[index]!.item)) {
      now.forEach((token, index) => marked.push({ token: hunk.from + index, start: 0, end: token.text.length, change: "formatted" }));
      continue;
    }
    const runs = runsOf(was);
    if (runs.length) struck.push({ before: hunk.from, inside: 0, runs });
    now.forEach((token, index) => { if (token.text) marked.push({ token: hunk.from + index, start: 0, end: token.text.length, change: "added" }); });
  }
  return { struck, marked };
}

export { empty as isEmptyPassage };
