import { $getRoot, $isElementNode, $isTextNode, $parseSerializedNode, type ElementNode, type LexicalEditor, type LexicalNode, type SerializedLexicalNode } from "@payloadcms/richtext-lexical/lexical";
import { similarity, splitWords, stable, toPassage, withTokens, type Passage, type SerializedNode } from "../passages";
import { withoutSyncState } from "./binding";

/**
 * Changing a shared document from the server with the smallest edit that does
 * it, so people writing at the same moment keep their cursors and their words
 * (docs/collaborative-writing.md#accepting).
 */

/** The article as it should be: each passage, and which current one (by position) it continues. */
export type TargetPassage = { from: number | null; node: SerializedNode };

type WithSetters = { setTag?(tag: string): unknown; setListType?(type: string): unknown; setFields?(fields: Record<string, unknown>, quiet?: boolean): unknown; setFormat?(format: never): unknown; setIndent?(indent: number): unknown; setChecked?(checked?: boolean): unknown };

const exported = (node: LexicalNode): SerializedNode => {
  const json = node.exportJSON() as unknown as SerializedNode;
  if ($isElementNode(node)) json.children = node.getChildren().map(exported);
  return withoutSyncState(json);
};

/** What a person would see of a node; bookkeeping (`version`, `direction`, `textFormat`) is not a difference. */
const seen = (node: SerializedNode): string => {
  const strip = (value: SerializedNode): SerializedNode => {
    const { version: _v, direction: _d, textFormat: _f, textStyle: _s, value: _n, ...rest } = value;
    return { ...rest, ...(value.children ? { children: value.children.map(strip) } : {}) };
  };
  return stable(strip(node));
};

function $patchText(node: LexicalNode, next: SerializedNode): boolean {
  if (!$isTextNode(node) || next.type !== "text" || node.getType() !== "text" || node.getFormat() !== Number(next.format ?? 0) || node.getStyle() !== String(next.style ?? "")) return false;
  const before = node.getTextContent();
  const after = String(next.text ?? "");
  if (before === after) return true;
  // Whole words at both ends, so the splice never lands inside a character pair.
  const a = splitWords(before);
  const b = splitWords(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const start = a.slice(0, head).join("").length;
  node.spliceText(start, before.length - start - a.slice(a.length - tail).join("").length, b.slice(head, b.length - tail).join(""));
  return true;
}

/** How much of `next` a node already holds, or 0 when it can't become it in place. */
function likeness(node: LexicalNode, have: SerializedNode, next: SerializedNode): number {
  if (seen(have) === seen(next)) return 10_000 + String(have.text ?? "").length;
  if ($isTextNode(node)) {
    if (node.getType() !== "text" || next.type !== "text" || node.getFormat() !== Number(next.format ?? 0) || node.getStyle() !== String(next.style ?? "")) return 0;
    const a = node.getTextContent();
    const b = String(next.text ?? "");
    let shared = 0;
    while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared += 1;
    let tail = 0;
    while (tail < a.length - shared && tail < b.length - shared && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
    return shared + tail;
  }
  if (!$isElementNode(node) || have.type !== next.type) return 0;
  if (stable(have.fields ?? null) !== stable(next.fields ?? null)) return 0;
  const words = (value: SerializedNode): string => (value.type === "text" ? String(value.text ?? "") : (value.children ?? []).map(words).join(" "));
  return Math.round(similarity(words(have), words(next)) * 100);
}

/**
 * Make an element's children the target, keeping every node that can become
 * its counterpart. A text node someone is typing in must stay the same node:
 * replacing it would strand their next words in the shared document.
 */
function $patchChildren(parent: ElementNode, next: readonly SerializedNode[]): void {
  const current = parent.getChildren();
  const have = current.map(exported);
  const rows = current.length;
  const columns = next.length;
  const width = columns + 1;
  const best = new Float64Array((rows + 1) * width);
  const scores = new Float64Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = columns - 1; j >= 0; j -= 1) {
      const score = likeness(current[i]!, have[i]!, next[j]!);
      scores[i * width + j] = score;
      best[i * width + j] = Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!, score ? score + best[(i + 1) * width + j + 1]! : 0);
    }
  }
  const kept = new Map<number, LexicalNode>();
  for (let i = 0, j = 0; i < rows && j < columns;) {
    const score = scores[i * width + j]!;
    if (score && best[i * width + j] === score + best[(i + 1) * width + j + 1]!) { kept.set(j, current[i]!); i += 1; j += 1; }
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  const staying = new Set([...kept.values()].map((node) => node.getKey()));
  let before: LexicalNode | null = null;
  next.forEach((json, index) => {
    let node = kept.get(index) ?? null;
    if (node && seen(exported(node)) !== seen(json) && !$patchText(node, json) && !$patchElement(node, json)) staying.delete(node.getKey());
    if (!node || !staying.has(node.getKey())) {
      node = $parseSerializedNode(json as unknown as SerializedLexicalNode);
      const first: LexicalNode | null = parent.getFirstChild();
      if (before) before.insertAfter(node, false);
      else if (first) first.insertBefore(node, false);
      else parent.append(node);
    }
    before = node;
  });
  for (const node of current) if (!staying.has(node.getKey()) && node.isAttached()) node.remove(true);
}

/** Change a node in place, keeping its identity. False when it has to be replaced. */
function $patchElement(node: LexicalNode, next: SerializedNode): boolean {
  if (node.getType() !== next.type) return false;
  const target = node as LexicalNode & WithSetters;
  if (next.fields && typeof target.setFields === "function") {
    target.setFields(next.fields as Record<string, unknown>, true);
    if (!$isElementNode(node)) return true;
  }
  if (!$isElementNode(node)) return seen(exported(node)) === seen(next);
  if (typeof next.tag === "string" && node.getType() === "heading") target.setTag?.(next.tag);
  if (typeof next.listType === "string") target.setListType?.(next.listType);
  if (node.getType() === "listitem" && typeof next.checked === "boolean") target.setChecked?.(next.checked);
  if (node.getFormatType() !== (next.format ?? "")) target.setFormat?.((next.format ?? "") as never);
  if (node.getType() !== "listitem" && node.getIndent() !== Number(next.indent ?? 0)) target.setIndent?.(Number(next.indent ?? 0));
  $patchChildren(node, next.children ?? []);
  return true;
}

/** Lexical joins neighbouring lists of one kind; they say the same thing either way. */
function joinLists(passages: readonly Passage[]): string[] {
  const joined: Passage[] = [];
  for (const passage of passages) {
    const last = joined.at(-1);
    if (last?.type === "list" && passage.type === "list" && stable(last.attrs) === stable(passage.attrs) && last.kind === "text" && passage.kind === "text") joined[joined.length - 1] = withTokens(last, [...last.tokens, ...passage.tokens]);
    else joined.push(passage);
  }
  return joined.map((passage) => passage.key);
}

/**
 * Make the editor's body the target, passage by passage. Throws rather than
 * leave something it couldn't match. `read` hides what isn't part of the
 * words (a suggestion's struck-through text); null hides the whole node.
 */
export function applyPassages(editor: LexicalEditor, target: readonly TargetPassage[], options: { read?: (node: SerializedNode) => SerializedNode | null; tag?: string } = {}): void {
  const says = (node: LexicalNode) => {
    const json = options.read ? options.read(exported(node)) : exported(node);
    return json && toPassage(json);
  };
  editor.update(() => {
    const root = $getRoot();
    const current = root.getChildren();
    const kept = new Set<number>();
    let before: LexicalNode | null = null;
    for (const { from, node: json } of target) {
      const existing: LexicalNode | null = from === null ? null : current[from] ?? null;
      let node = existing;
      const key = toPassage(json).key;
      const matches = () => says(existing!)?.key === key;
      if (existing && !matches() && !($patchElement(existing, json) && matches())) {
        node = $parseSerializedNode(json as unknown as SerializedLexicalNode);
        existing.insertAfter(node, false);
        existing.remove(true);
      }
      if (from !== null) kept.add(from);
      if (!node) {
        node = $parseSerializedNode(json as unknown as SerializedLexicalNode);
        if (before) before.insertAfter(node, false);
        else if (root.getFirstChild()) root.getFirstChild()!.insertBefore(node, false);
        else root.append(node);
      }
      before = node;
    }
    current.forEach((node, index) => { if (!kept.has(index) && node.isAttached()) node.remove(true); });
  }, { discrete: true, ...(options.tag ? { tag: options.tag } : {}) });
  const result = joinLists(editor.getEditorState().read(() => $getRoot().getChildren().map(says).filter((entry) => entry !== null)));
  const wanted = joinLists(target.map((entry) => toPassage(entry.node)));
  if (stable(result) !== stable(wanted)) throw new Error("The change could not be applied to the shared draft exactly.");
}
