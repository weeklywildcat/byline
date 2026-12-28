import { splitWords, stable, tokenKey, tokensText, tokenWords, type Passage, type Token } from "./model";

/** A stretch that differs: `before[start, end)` became `after[from, to)`. */
export type Hunk = { start: number; end: number; from: number; to: number };

/** Longest common subsequence of two key lists, as index pairs. */
export function commonPairs(before: readonly string[], after: readonly string[]): Array<[number, number]> {
  let head = 0;
  while (head < before.length && head < after.length && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < before.length - head && tail < after.length - head && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  const rows = before.length - head - tail;
  const columns = after.length - head - tail;
  const pairs: Array<[number, number]> = [];
  for (let index = 0; index < head; index += 1) pairs.push([index, index]);
  // Two very long texts with nothing in common at either end: shown as replaced whole.
  if (rows && columns && rows * columns <= 4_000_000) {
    const width = columns + 1;
    const table = new Uint16Array((rows + 1) * width);
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = columns - 1; j >= 0; j -= 1) {
        table[i * width + j] = before[head + i] === after[head + j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      if (before[head + i] === after[head + j]) { pairs.push([head + i, head + j]); i += 1; j += 1; }
      else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i += 1;
      else j += 1;
    }
  }
  for (let index = tail; index > 0; index -= 1) pairs.push([before.length - index, after.length - index]);
  return pairs;
}

export function hunksBetween(before: readonly string[], after: readonly string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...commonPairs(before, after), [before.length, after.length] as [number, number]]) {
    if (x > i || y > j) hunks.push({ start: i, end: x, from: j, to: y });
    i = x + 1;
    j = y + 1;
  }
  return hunks;
}

/** Hunks with only space or one short word between them read as one change. */
export function joinHunks(hunks: readonly Hunk[], before: readonly Token[], gap = 3): Hunk[] {
  const joined: Hunk[] = [];
  for (const hunk of hunks) {
    const last = joined.at(-1);
    const between = last ? before.slice(last.end, hunk.start) : [];
    const words = between.filter((token) => token.text.trim()).length;
    if (last && between.length <= gap && words <= 1 && !between.some((token) => token.item !== null)) { last.end = hunk.end; last.to = hunk.to; }
    else joined.push({ ...hunk });
  }
  return joined;
}

export const tokenHunks = (before: readonly Token[], after: readonly Token[]) => hunksBetween(before.map(tokenKey), after.map(tokenKey));

export type WordPart = { text: string; change: "same" | "added" | "removed" | "formatted"; format?: number; link?: boolean };

/** Word-by-word differences between two plain texts. */
export function wordDiff(before: string, after: string): Array<{ text: string; change: "same" | "added" | "removed" }> {
  const a = splitWords(before);
  const b = splitWords(after);
  const parts: Array<{ text: string; change: "same" | "added" | "removed" }> = [];
  const push = (text: string, change: "same" | "added" | "removed") => {
    const last = parts.at(-1);
    if (last && last.change === change) last.text += text;
    else if (text) parts.push({ text, change });
  };
  let i = 0;
  for (const hunk of [...hunksBetween(a, b), { start: a.length, end: a.length, from: b.length, to: b.length }]) {
    push(a.slice(i, hunk.start).join(""), "same");
    push(a.slice(hunk.start, hunk.end).join(""), "removed");
    push(b.slice(hunk.from, hunk.to).join(""), "added");
    i = hunk.end;
  }
  return parts;
}

/** Word-by-word differences between two passages' tokens, telling a change of words from a change of formatting. */
export function tokenParts(before: readonly Token[], after: readonly Token[]): WordPart[] {
  const parts: WordPart[] = [];
  const push = (token: Token, change: WordPart["change"], first: boolean) => {
    const text = token.item !== null ? (first ? "" : "\n") : token.text;
    if (!text) return;
    const last = parts.at(-1);
    const link = token.link !== null;
    if (last && last.change === change && last.format === token.format && last.link === link) last.text += text;
    else parts.push({ text, change, format: token.format, link });
  };
  let i = 0;
  let j = 0;
  for (const [x, y] of [...commonPairs(before.map(tokenWords), after.map(tokenWords)), [before.length, after.length] as [number, number]]) {
    while (i < x) push(before[i]!, "removed", i++ === 0);
    while (j < y) push(after[j]!, "added", j++ === 0);
    if (x < before.length && y < after.length) push(after[y]!, tokenKey(before[x]!) === tokenKey(after[y]!) ? "same" : "formatted", y === 0);
    i = x + 1;
    j = y + 1;
  }
  return parts;
}

/** How alike two texts are, 0 to 1, by the words they share. */
export function similarity(a: string, b: string): number {
  const left = new Set(splitWords(a).filter((word) => word.trim()));
  const right = new Set(splitWords(b).filter((word) => word.trim()));
  if (!left.size && !right.size) return 1;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/** An edited passage keeps most of its words; a block keeps its id. Below this they are different passages. */
const ALIKE = 0.4;

function likeness(a: Passage, b: Passage): number {
  if (a.kind !== b.kind) return 0;
  if (a.kind === "block") {
    if (a.type !== b.type || a.blockType !== b.blockType) return 0;
    if (a.blockId && b.blockId) return a.blockId === b.blockId ? 1 : 0;
    return 0.6;
  }
  const words = similarity(a.text, b.text);
  if (!a.text.trim() && !b.text.trim()) return a.type === b.type ? 1 : 0;
  // A sentence added to a short paragraph is still that paragraph.
  const short = a.text.trim() && b.text.trim() && (a.text.includes(b.text.trim()) || b.text.includes(a.text.trim())) ? ALIKE + 0.05 : 0;
  return Math.max(words, short) - (a.type === b.type ? 0 : 0.05);
}

/** Which passage of `after` each passage of `before` became, in order: the same ones first, then edited ones between them. */
export function alignPassages(before: readonly Passage[], after: readonly Passage[]): Array<[number, number]> {
  const exact = commonPairs(before.map((entry) => entry.key), after.map((entry) => entry.key));
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...exact, [before.length, after.length] as [number, number]]) {
    if (x > i && y > j) pairs.push(...alignGap(before, after, i, x, j, y));
    if (x < before.length) pairs.push([x, y]);
    i = x + 1;
    j = y + 1;
  }
  return pairs;
}

function alignGap(before: readonly Passage[], after: readonly Passage[], i0: number, i1: number, j0: number, j1: number): Array<[number, number]> {
  const rows = i1 - i0;
  const columns = j1 - j0;
  if (rows * columns > 40_000) return [];
  const width = columns + 1;
  const scores = new Float64Array(rows * columns);
  const best = new Float64Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      const score = likeness(before[i0 + i]!, after[j0 + j]!);
      scores[i * columns + j] = score >= ALIKE ? score : 0;
      best[i * width + j] = Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!, score >= ALIKE ? score + best[(i + 1) * width + j + 1]! : 0);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    const score = scores[i * columns + j]!;
    if (score > 0 && best[i * width + j] === score + best[(i + 1) * width + j + 1]!) { pairs.push([i0 + i, j0 + j]); i += 1; j += 1; }
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  return pairs;
}

/** Which of a block's fields differ. */
export function changedFields(before: Passage, after: Passage): string[] {
  const names = new Set([...Object.keys(before.fields ?? {}), ...Object.keys(after.fields ?? {})]);
  return [...names].filter((name) => stable(before.fields?.[name] ?? null) !== stable(after.fields?.[name] ?? null));
}

export type ComparedRow = {
  /** Stable for this pair of versions: a row can be named when restoring it. */
  id: string;
  change: "same" | "changed" | "added" | "removed";
  before: Passage | null;
  after: Passage | null;
  beforeIndex: number | null;
  afterIndex: number | null;
  /** Words for a text passage; empty for blocks. */
  parts: WordPart[];
  /** Block fields that differ, or how the passage's shape changed ("type", "tag", "align"). */
  fields: string[];
};

/** Two bodies, passage by passage, in reading order. */
export function comparePassages(before: readonly Passage[], after: readonly Passage[]): ComparedRow[] {
  const rows: ComparedRow[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...alignPassages(before, after), [before.length, after.length] as [number, number]]) {
    for (; i < x; i += 1) rows.push({ id: `b${i}`, change: "removed", before: before[i]!, after: null, beforeIndex: i, afterIndex: null, parts: [{ text: before[i]!.text, change: "removed" }], fields: [] });
    for (; j < y; j += 1) rows.push({ id: `a${j}`, change: "added", before: null, after: after[j]!, beforeIndex: null, afterIndex: j, parts: [{ text: after[j]!.text, change: "added" }], fields: [] });
    if (x >= before.length) break;
    const a = before[x]!;
    const b = after[y]!;
    const shape = a.kind === "text" ? [...(a.type === b.type ? [] : ["type"]), ...[...new Set([...Object.keys(a.attrs), ...Object.keys(b.attrs)])].filter((name) => a.attrs[name] !== b.attrs[name])] : changedFields(a, b);
    rows.push({ id: `a${y}`, change: a.key === b.key ? "same" : "changed", before: a, after: b, beforeIndex: x, afterIndex: y, parts: a.kind === "text" ? tokenParts(a.tokens, b.tokens) : [], fields: shape });
    i = x + 1;
    j = y + 1;
  }
  return rows;
}

export type ChangeCounts = { wordsAdded: number; wordsRemoved: number; changed: number; added: number; removed: number };

/** "+42 −8": how much changed, for a line in the history. */
export function countChanges(rows: readonly ComparedRow[]): ChangeCounts {
  const counts: ChangeCounts = { wordsAdded: 0, wordsRemoved: 0, changed: 0, added: 0, removed: 0 };
  for (const row of rows) {
    if (row.change !== "same") counts[row.change] += 1;
    if (row.change === "same") continue;
    for (const part of row.parts) {
      const words = splitWords(part.text).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
      if (part.change === "added") counts.wordsAdded += words;
      if (part.change === "removed") counts.wordsRemoved += words;
    }
  }
  return counts;
}

export { tokensText };
