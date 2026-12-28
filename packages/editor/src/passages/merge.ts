import { alignPassages, tokenHunks, type Hunk } from "./diff";
import { plainTokens, splitWords, stable, tokenKey, withTokens, type Passage, type SerializedNode, type Token } from "./model";
import { hunksBetween } from "./diff";

/**
 * Three-way merging over passages (docs/collaborative-writing.md#merging):
 * what each side did to the version they both started from. Independent
 * changes combine; two different changes to the same words, or one side
 * rewriting what the other deleted, are conflicts a person settles. Nothing
 * is ever decided by which side was later.
 */

type Changes = { start: number; end: number; tokens: readonly Token[] };

/** Both sides' tokens over base[start, end), where at least one of them changed something. */
function side(hunks: readonly Hunk[], base: readonly Token[], tokens: readonly Token[], start: number, end: number): Changes {
  const out: Token[] = [];
  let at = start;
  for (const hunk of hunks) {
    if (hunk.end < start || hunk.start > end) continue;
    out.push(...base.slice(at, hunk.start), ...tokens.slice(hunk.from, hunk.to));
    at = hunk.end;
  }
  out.push(...base.slice(at, end));
  return { start, end, tokens: out };
}

const sameTokens = (a: readonly Token[], b: readonly Token[]) => a.length === b.length && a.every((token, index) => tokenKey(token) === tokenKey(b[index]!));

/** Merge two edits of the same words, or null where they disagree. */
export function mergeTokens(base: readonly Token[], ours: readonly Token[], theirs: readonly Token[]): Token[] | null {
  const mine = tokenHunks(base, ours);
  const yours = tokenHunks(base, theirs);
  const out: Token[] = [];
  let at = 0;
  let i = 0;
  let j = 0;
  while (i < mine.length || j < yours.length) {
    const first = !yours[j] || (mine[i] && mine[i]!.start <= yours[j]!.start) ? mine[i]! : yours[j]!;
    let { start, end } = first;
    const from = { i, j };
    // Changes that overlap or touch are one question.
    for (;;) {
      if (mine[i] && mine[i]!.start <= end) { start = Math.min(start, mine[i]!.start); end = Math.max(end, mine[i]!.end); i += 1; }
      else if (yours[j] && yours[j]!.start <= end) { start = Math.min(start, yours[j]!.start); end = Math.max(end, yours[j]!.end); j += 1; }
      else break;
    }
    out.push(...base.slice(at, start));
    const a = side(mine.slice(from.i, i), base, ours, start, end);
    const b = side(yours.slice(from.j, j), base, theirs, start, end);
    if (j === from.j) out.push(...a.tokens);
    else if (i === from.i) out.push(...b.tokens);
    else if (sameTokens(a.tokens, b.tokens)) out.push(...a.tokens);
    else return null;
    at = end;
  }
  out.push(...base.slice(at));
  return out;
}

/** Merge two edits of one passage, or null where they disagree. */
export function mergePassage(base: Passage, ours: Passage, theirs: Passage): Passage | null {
  if (ours.key === theirs.key || theirs.key === base.key) return ours;
  if (ours.key === base.key) return theirs;
  if (base.kind !== ours.kind || base.kind !== theirs.kind) return null;
  if (base.kind === "block") {
    if (!base.fields || !ours.fields || !theirs.fields || base.blockType !== ours.blockType || base.blockType !== theirs.blockType) return null;
    const fields: Record<string, unknown> = {};
    for (const name of new Set([...Object.keys(ours.fields), ...Object.keys(theirs.fields)])) {
      const was = stable(base.fields[name] ?? null);
      const a = stable(ours.fields[name] ?? null);
      const b = stable(theirs.fields[name] ?? null);
      if (a !== b && a !== was && b !== was) return null;
      const value = a === was ? theirs.fields[name] : ours.fields[name];
      if (value !== undefined) fields[name] = value;
    }
    const node = { ...ours.node, fields };
    return { ...ours, fields, node, key: `block:${ours.type}:${stable(fields)}` };
  }
  const tokens = mergeTokens(base.tokens, ours.tokens, theirs.tokens);
  if (!tokens) return null;
  if (ours.type !== base.type && theirs.type !== base.type && ours.type !== theirs.type) return null;
  const shaped = ours.type !== base.type ? ours : theirs.type !== base.type ? theirs : null;
  const attrs: Passage["attrs"] = {};
  for (const name of new Set([...Object.keys(ours.attrs), ...Object.keys(theirs.attrs)])) {
    const [was, a, b] = [base.attrs[name], ours.attrs[name], theirs.attrs[name]];
    // A changed kind of passage brings its own attributes (a heading's level).
    if (shaped && (name === "tag" || name === "listType" || name === "start")) { if (shaped.attrs[name] !== undefined) attrs[name] = shaped.attrs[name]!; continue; }
    if (a !== b && a !== was && b !== was) return null;
    const value = a === was ? b : a;
    if (value !== undefined) attrs[name] = value;
  }
  return withTokens(ours, tokens, { type: (shaped ?? ours).type, attrs });
}

export type MergeItem = {
  id: string;
  /**
   * `same`: untouched, or only the current draft changed it. `proposed`: the
   * proposal's change goes in as is. `merged`: both changed it, in different
   * places. `conflict`: a person decides.
   */
  state: "same" | "proposed" | "merged" | "conflict";
  /** Why it needs a decision. */
  reason: "edited-both" | "edited-removed" | "removed-edited" | "added-both" | null;
  base: Passage[];
  current: Passage[];
  proposed: Passage[];
  result: Passage[] | null;
};

const keys = (list: readonly Passage[]) => list.map((entry) => entry.key).join("\u0003");

/** What the proposal would do to the current draft, in reading order. */
export function mergePassages(base: readonly Passage[], current: readonly Passage[], proposed: readonly Passage[]): MergeItem[] {
  const mine = new Map(alignPassages(base, current));
  const yours = new Map(alignPassages(base, proposed));
  const items: MergeItem[] = [];
  const add = (item: Omit<MergeItem, "id">) => { items.push({ id: `m${items.length}`, ...item }); };
  let i = 0;
  let j = 0;
  const inserted = (toCurrent: number, toProposed: number) => {
    const a = current.slice(i, toCurrent);
    const b = proposed.slice(j, toProposed);
    i = toCurrent;
    j = toProposed;
    if (!a.length && !b.length) return;
    if (!b.length) for (const entry of a) add({ state: "same", reason: null, base: [], current: [entry], proposed: [], result: [entry] });
    else if (!a.length) add({ state: "proposed", reason: null, base: [], current: [], proposed: b, result: b });
    else if (keys(a) === keys(b)) for (const entry of a) add({ state: "same", reason: null, base: [], current: [entry], proposed: [entry], result: [entry] });
    else add({ state: "conflict", reason: "added-both", base: [], current: a, proposed: b, result: null });
  };
  for (let index = 0; index < base.length; index += 1) {
    const at = mine.get(index);
    const to = yours.get(index);
    // Insertions sit before the next passage that is still there on each side.
    if (at !== undefined || to !== undefined) inserted(at ?? i, to ?? j);
    const was = base[index]!;
    const a = at === undefined ? null : current[at]!;
    const b = to === undefined ? null : proposed[to]!;
    if (at !== undefined) i = at + 1;
    if (to !== undefined) j = to + 1;
    if (!a && !b) continue;
    if (a && b) {
      const merged = mergePassage(was, a, b);
      const state = !merged ? "conflict" : merged.key === a.key ? "same" : a.key === was.key ? "proposed" : "merged";
      add({ state, reason: merged ? null : "edited-both", base: [was], current: [a], proposed: [b], result: merged ? [merged] : null });
    } else if (a) {
      const clean = a.key === was.key;
      add({ state: clean ? "proposed" : "conflict", reason: clean ? null : "removed-edited", base: [was], current: [a], proposed: [], result: clean ? [] : null });
    } else {
      const clean = b!.key === was.key;
      if (clean) add({ state: "same", reason: null, base: [was], current: [], proposed: [b!], result: [] });
      else add({ state: "conflict", reason: "edited-removed", base: [was], current: [], proposed: [b!], result: null });
    }
  }
  inserted(current.length, proposed.length);
  return items;
}

/** How a person settled one change. `text` replaces the passage's words, keeping the formatting of the words that stay. */
export type MergeChoice = { use: "current" | "proposed" | "both" | "merged"; text?: undefined } | { use: "text"; text: string };

/** The passages one item becomes, or null while it still needs a decision. */
export function settleItem(item: MergeItem, choice: MergeChoice | undefined): Passage[] | null {
  if (!choice || choice.use === "merged") return item.result;
  if (choice.use === "current") return item.current;
  if (choice.use === "proposed") return item.proposed;
  if (choice.use === "both") return [...item.current, ...item.proposed];
  const like = item.current[0] ?? item.proposed[0] ?? item.base[0];
  if (!like || like.kind !== "text" || choice.use !== "text") return null;
  return choice.text.split(/\n{2,}/).filter((part) => part.trim()).map((part, index) => (index === 0 ? retext(like, part.trim()) : retext(withTokens(like, [], { type: "paragraph", attrs: {} }), part.trim())));
}

export function settleMerge(items: readonly MergeItem[], choices: Readonly<Record<string, MergeChoice>>): { nodes: SerializedNode[]; unsettled: string[] } {
  const nodes: SerializedNode[] = [];
  const unsettled: string[] = [];
  for (const item of items) {
    const result = settleItem(item, choices[item.id]);
    if (!result) unsettled.push(item.id);
    else nodes.push(...result.map((entry) => entry.node));
  }
  return { nodes, unsettled };
}

/** The same passage with other words. Words that stay keep their formatting and links; new ones look like their neighbour. */
export function retext(passage: Passage, text: string): Passage {
  const before = passage.tokens;
  const lines = passage.type === "list" ? text.split("\n") : null;
  const starts = before.filter((token) => token.item !== null);
  const next: Token[] = lines
    ? lines.flatMap((line, index) => [{ ...(starts[index] ?? starts.at(-1) ?? { text: "", format: 0, style: "", link: null, atom: null, item: stable({ depth: 0, list: passage.attrs.listType ?? "bullet" }) }) }, ...plainTokens(line)])
    : plainTokens(text);
  const words = (token: Token) => (token.item !== null ? "\u0004" : token.text);
  const out: Token[] = [];
  let at = 0;
  for (const hunk of [...hunksBetween(before.map(words), next.map(words)), { start: before.length, end: before.length, from: next.length, to: next.length }]) {
    out.push(...before.slice(at, hunk.start));
    const like = before[hunk.start] && before[hunk.start]!.item === null && hunk.end > hunk.start ? before[hunk.start]! : out.at(-1) ?? null;
    out.push(...next.slice(hunk.from, hunk.to).map((token) => (token.item !== null || token.atom !== null ? token : { ...token, format: like?.format ?? 0, style: like?.style ?? "" })));
    at = hunk.end;
  }
  return withTokens(passage, out);
}

export { splitWords };
