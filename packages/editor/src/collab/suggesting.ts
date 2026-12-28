import {
  $addUpdateTag, $createTextNode, $getNodeByKey, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $parseSerializedNode, $setSelection, HISTORY_MERGE_TAG,
  type ElementNode, type LexicalEditor, type LexicalNode, type PointType, type SerializedLexicalNode, type TextNode
} from "@payloadcms/richtext-lexical/lexical";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import {
  alreadyMade, bodyPassages, changesIn, marksBetween, pairCopy, placeChanges, stable, tokenStarts, toPassage, wordDiff,
  type CopiedPassage, type Passage, type PlacedPassage, type ProposedChange, type SerializedBody, type SerializedNode
} from "../passages";
import { bindEditor, exportBody, withoutSyncState } from "./binding";
import { applyPassages, type TargetPassage } from "./passage-edit";
import { sharedPassages } from "./passages";
import { $walk, cleanText, GONE, isStruck, STRUCK, type Leaf, type Walk } from "./spots";

/**
 * Suggesting mode (docs/collaborative-writing.md#suggesting).
 *
 * The editor holds a private copy of the shared draft, so typing works
 * exactly as it does in Writing, and nothing typed can reach the draft: the
 * copy is connected to nothing. What the copy changes is worked out by comparing
 * it with the draft (passages/copy.ts). Words the copy removed are drawn back
 * in as struck-through nodes that are never part of the words; they are a
 * drawing of the comparison, redone after every edit.
 *
 * When the draft changes, the copy is brought up to it and the person's own
 * changes are put back on top. One that no longer fits leaves the copy and is
 * handed over as a conflict, with its words intact.
 */

/** A node without what is only drawn. Null for a removed passage drawn in place. */
export function withoutStruck(node: SerializedNode): SerializedNode | null {
  let gone = false;
  let kept = false;
  const strip = (value: SerializedNode): SerializedNode => {
    if (!value.children) return value;
    const children: SerializedNode[] = [];
    for (const child of value.children) {
      if (child.type === "text" && isStruck(child.style)) { gone ||= String(child.style).includes("gone"); continue; }
      const next = strip(child);
      // A link left holding nothing but struck words isn't there any more.
      if ((child.type === "link" || child.type === "autolink") && child.children?.length && !next.children?.length) continue;
      if (child.type !== "listitem" && child.type !== "list" && child.type !== "linebreak") kept = true;
      children.push(next);
    }
    return { ...value, children };
  };
  const clean = strip(node);
  return gone && !kept ? null : clean;
}

/** Where a new or reformatted stretch is on the canvas, for the page to underline. */
export type SuggestionMark = { key: string; start: number; end: number; change: "added" | "formatted" };

export type SuggestingSession = {
  /** What the copy changes now, in reading order. */
  changes: () => ProposedChange[];
  /** Changes that stopped fitting when the draft moved on. Handed over once they are stored. */
  conflicts: () => ProposedChange[];
  clearConflicts: (stored: readonly ProposedChange[]) => void;
  marks: () => SuggestionMark[];
  /** The draft's passages that are on the canvas, by the editor's node keys. */
  passages: () => Array<{ id: string; key: string }>;
  /** Take changes out of the copy (they were turned down). */
  drop: (changes: readonly ProposedChange[]) => void;
  /** Show these changes instead of the ones there now (for reading along with everyone's suggestions). */
  replace: (changes: readonly ProposedChange[]) => void;
  /** Bring the copy up to the draft now, rather than when typing pauses. */
  refresh: () => void;
  /** Undo and redo this person's own suggesting, never what others did. */
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  /** Draw again, once the browser has finished composing a character. */
  redraw: () => void;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
};

type Copied = CopiedPassage & { index: number };
export type SuggestingOptions = {
  /** A detached editor with the same nodes, to work on documents off the page. */
  detached: () => LexicalEditor;
  /** Suggestions to start with (this person's own, stored earlier). */
  initial?: readonly ProposedChange[];
  /** Something that can't be suggested was put back as it was. */
  onRefused?: () => void;
  /** How long the draft has to be quiet before the copy follows it. */
  delay?: number;
};

/** An update with this tag is drawing, not writing. */
const DRAWING_TAG = "byline-drawing";
const EMPTY: TargetPassage = { from: null, node: { type: "paragraph", version: 1, direction: null, format: "", indent: 0, textFormat: 0, textStyle: "", children: [] } };
/** One undo step: the changes as they were, and the cursor. */
type Step = { changes: ProposedChange[]; caret: Caret };

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const changeKey = (change: ProposedChange) => stable([change.passages, change.after, change.base.map((node) => toPassage(node).key), change.proposed.map((node) => toPassage(node).key)]);

export async function openSuggesting(editor: LexicalEditor, accepted: Doc, options: SuggestingOptions): Promise<SuggestingSession> {
  // Follows the draft; nobody types in it.
  const mirror = options.detached();
  const mirrored = new Doc();
  const mirrorSession = bindEditor(mirror, mirrored);
  applyUpdate(mirrored, encodeStateAsUpdate(accepted), "draft");
  const follow = (update: Uint8Array) => { applyUpdate(mirrored, update, "draft"); later(); };
  accepted.on("update", follow);
  await settle();
  const readDraft = (): PlacedPassage[] => {
    const ids = sharedPassages(mirrored);
    const passages = bodyPassages(exportBody(mirror) as SerializedBody);
    if (ids.length !== passages.length) throw new Error("The shared draft's passages could not be read.");
    return passages.map((passage, index) => ({ id: ids[index]!.id, passage }));
  };

  let base = readDraft();
  /** Which of the draft's passages each of the copy's continues, by the editor's node keys. */
  const continues = new Map<string, string>();
  const conflicts: ProposedChange[] = [];
  let changes: ProposedChange[] = [];
  let marks: SuggestionMark[] = [];
  let disposed = false;
  let scheduled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();
  const announce = () => { for (const listener of listeners) listener(); };
  const undone: Step[] = [];
  const done: Step[] = [];
  let lastEdit = 0;
  let caretBefore: Caret = null;

  /** The copy's passages as they read, with where each is on the canvas. */
  function read(): Copied[] {
    const state = editor.getEditorState();
    const keys = state.read(() => $getRoot().getChildrenKeys());
    return (state.toJSON().root.children as unknown as SerializedNode[]).flatMap((child, index) => {
      const node = withoutStruck(withoutSyncState(child));
      return node ? [{ id: continues.get(keys[index]!) ?? null, passage: toPassage(node), index }] : [];
    });
  }

  /** Make the copy say this, changing only what differs. */
  function write(copy: ReadonlyArray<{ id: string | null; from: number | null; passage: Passage }>) {
    const targets = inPlace(copy);
    applyPassages(editor, targets.length ? targets.map((entry) => ({ from: entry.from, node: entry.passage.node })) : [EMPTY], { read: withoutStruck, tag: DRAWING_TAG });
    const keys = editor.getEditorState().read(() => $getRoot().getChildrenKeys());
    continues.clear();
    if (keys.length === targets.length) targets.forEach((entry, index) => { if (entry.id !== null) continues.set(keys[index]!, entry.id); });
  }

  /** Put these changes on the draft and show the result, each passage staying the node it is so the cursor stays with it. */
  function show(wanted: readonly ProposedChange[], caret: Caret) {
    const placed = placeChanges(base, wanted);
    const mine = read();
    const at = new Map(mine.flatMap((entry) => (entry.id === null ? [] : [[entry.id, entry.index] as const])));
    const added = mine.filter((entry) => entry.id === null);
    write(placed.copy.map((entry) => {
      if (entry.id !== null) return { ...entry, from: at.get(entry.id) ?? null };
      const same = added.findIndex((own) => own.passage.key === entry.passage.key);
      return { ...entry, from: same === -1 ? null : added.splice(same, 1)[0]!.index };
    }));
    redraw();
    placeCaret(editor, caret);
    return placed.outcomes;
  }

  /** Work out what changed and draw it. Never during composition: touching the text would end it. */
  function redraw() {
    if (editor.isComposing()) return;
    let now = read();
    const repaired = repair(base, now);
    if (repaired) {
      write(repaired);
      options.onRefused?.();
      now = read();
    }
    changes = changesIn(base, now);
    marks = draw(editor, base, now);
    announce();
  }

  /** After something was typed: remember how it was, then draw. */
  function edited() {
    scheduled = false;
    if (disposed || editor.isComposing()) return;
    const before = changes;
    redraw();
    if (stable(before.map(changeKey)) !== stable(changes.map(changeKey))) {
      // Typing without a pause is one step, as it is in Writing.
      if (Date.now() - lastEdit > 500 || !done.length || undone.length) done.push({ changes: before, caret: caretBefore });
      if (done.length > 200) done.shift();
      undone.length = 0;
      lastEdit = Date.now();
      announce();
    }
    caretBefore = readCaret(editor);
  }

  function step(from: Step[], to: Step[]) {
    const next = from.pop();
    if (!next) return;
    to.push({ changes, caret: readCaret(editor) });
    show(next.changes.filter((change) => !alreadyMade([], base, change) || !change.base.length), next.caret);
    lastEdit = 0;
    caretBefore = readCaret(editor);
    announce();
  }

  /** Follow the draft once it has been quiet for a moment. */
  function later() {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; bringUp([]); }, options.delay ?? 400);
  }

  function bringUp(dropped: readonly ProposedChange[]) {
    if (disposed) return;
    if (editor.isComposing()) { if (dropped.length) setTimeout(() => bringUp(dropped), 100); else later(); return; }
    const next = readDraft();
    const unchanged = next.length === base.length && next.every((entry, index) => entry.id === base[index]!.id && entry.passage.key === base[index]!.passage.key);
    if (unchanged && !dropped.length) return;
    const without = new Set(dropped.map(changeKey));
    const open = changesIn(base, read()).filter((change) => !without.has(changeKey(change)) && !alreadyMade(base, next, change));
    const caret = readCaret(editor);
    base = next;
    show(open, caret).forEach((outcome, index) => { if (!outcome.ok) conflicts.push(open[index]!); });
    announce();
  }

  const initial = (options.initial ?? []).filter((change) => !change.base.length || !alreadyMade([], base, change));
  const placed = placeChanges(base, initial);
  placed.outcomes.forEach((outcome, index) => { if (!outcome.ok) conflicts.push(initial[index]!); });
  editor.update(() => {
    const root = $getRoot();
    root.clear();
    for (const entry of placed.copy) root.append($parseSerializedNode(entry.passage.node as unknown as SerializedLexicalNode));
    if (!placed.copy.length) root.append($parseSerializedNode(EMPTY.node as unknown as SerializedLexicalNode));
  }, { discrete: true, tag: DRAWING_TAG });
  write(placed.copy.map((entry, from) => ({ ...entry, from })));

  const removeListener = editor.registerUpdateListener(({ tags, dirtyElements, dirtyLeaves }) => {
    if (disposed || tags.has(DRAWING_TAG)) return;
    // Moving the cursor changes nothing.
    if (!dirtyElements.size && !dirtyLeaves.size) { if (!scheduled) caretBefore = readCaret(editor); return; }
    // An editor can't be changed from inside its own listener; this still runs before the page is painted.
    if (!scheduled) { scheduled = true; queueMicrotask(edited); }
  });

  redraw();
  return {
    changes: () => changes,
    conflicts: () => [...conflicts],
    clearConflicts: (stored) => { for (const change of stored) { const index = conflicts.indexOf(change); if (index !== -1) conflicts.splice(index, 1); } },
    marks: () => marks,
    passages: () => [...continues].map(([key, id]) => ({ id, key })),
    drop: (list) => bringUp(list),
    replace: (list) => {
      if (disposed) return;
      base = readDraft();
      show(list.filter((change) => !change.base.length || !alreadyMade([], base, change)), null);
      announce();
    },
    refresh: () => { if (timer) { clearTimeout(timer); timer = null; } bringUp([]); },
    redraw: () => { if (!disposed) edited(); },
    undo: () => step(done, undone),
    redo: () => step(undone, done),
    canUndo: () => done.length > 0,
    canRedo: () => undone.length > 0,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      accepted.off("update", follow);
      removeListener();
      mirrorSession.dispose();
      mirrored.destroy();
      listeners.clear();
    }
  };
}

/** Targets may only reuse nodes in order; one that moved is made again. */
function inPlace<T extends { from: number | null }>(targets: readonly T[]): T[] {
  let last = -1;
  return targets.map((entry) => {
    if (entry.from === null || entry.from <= last) return { ...entry, from: null };
    last = entry.from;
    return entry;
  });
}

/**
 * Photos, embeds and other blocks are changed in Writing. If one was added,
 * removed, moved or edited, or something was put inside the text that isn't
 * text, say what the copy should be instead.
 */
function repair(base: readonly PlacedPassage[], now: readonly Copied[]): Array<{ id: string | null; from: number | null; passage: Passage }> | null {
  const blocks = base.filter((entry) => entry.passage.kind === "block");
  const held = now.filter((entry) => entry.passage.kind === "block");
  const known = new Set(base.flatMap((entry) => entry.passage.tokens).map((token) => token.atom).filter((atom) => atom !== null));
  const foreign = (entry: Copied) => entry.passage.tokens.some((token) => token.atom !== null && !known.has(token.atom) && !/"type":"(?:linebreak|tab)"/.test(token.atom));
  const intact = held.length === blocks.length && held.every((entry, index) => entry.id === blocks[index]!.id && entry.passage.key === blocks[index]!.passage.key);
  if (intact && !now.some(foreign)) return null;
  const order = new Map(base.map((entry, index) => [entry.id, index]));
  const result: Array<{ id: string | null; from: number | null; passage: Passage }> = now.filter((entry) => entry.passage.kind === "text").map((entry) => ({
    id: entry.id, from: entry.index,
    passage: foreign(entry) ? retokened(entry.passage, known) : entry.passage
  }));
  for (const block of blocks) {
    const own = held.find((entry) => entry.id === block.id);
    const place = order.get(block.id)!;
    let at = 0;
    result.forEach((entry, index) => { if (entry.id !== null && order.get(entry.id)! < place) at = index + 1; });
    result.splice(at, 0, { id: block.id, from: own?.index ?? null, passage: block.passage });
  }
  return inPlace(result);
}

function retokened(passage: Passage, known: ReadonlySet<string | null>): Passage {
  const clean = (node: SerializedNode): SerializedNode => ({ ...node, ...(node.children ? { children: node.children.filter((child) => child.type === "text" || child.children || child.type === "linebreak" || child.type === "tab" || known.has(stable(child))).map(clean) } : {}) });
  return toPassage(clean(passage.node));
}

/* ----------------------------------------------------------------------- drawing */

type Wanted = { at: number; items: number; text: string; format: number };

function draw(editor: LexicalEditor, base: readonly PlacedPassage[], now: readonly Copied[]): SuggestionMark[] {
  const pairs = pairCopy(base, now);
  const baseOf = new Map(pairs.map(([from, to]) => [to, from]));
  const paired = new Set(pairs.map(([from]) => from));
  const marks: SuggestionMark[] = [];

  /** Removed passages, by the place in the copy they are drawn after (-1: the start). */
  const gone = new Map<number, SerializedNode[]>();
  let after = -1;
  const next = new Map(pairs);
  base.forEach((entry, index) => {
    const at = next.get(index);
    if (at !== undefined) after = now[at]!.index;
    else if (!paired.has(index) && entry.passage.kind === "text" && entry.passage.text.trim()) gone.set(after, [...(gone.get(after) ?? []), struckNode(entry.passage.node)]);
  });

  editor.update(() => {
    $addUpdateTag(HISTORY_MERGE_TAG);
    const root = $getRoot();
    const children = root.getChildren();
    const inCopy = new Map(now.map((entry, index) => [entry.index, index]));

    now.forEach((entry, index) => {
      const element = children[entry.index];
      if (!$isElementNode(element) || entry.passage.kind !== "text") return;
      const from = baseOf.get(index);
      const { struck, marked } = from === undefined
        ? { struck: [], marked: entry.passage.tokens.map((token, at) => ({ token: at, start: 0, end: token.text.length, change: "added" as const })) }
        : marksBetween(base[from]!.passage, entry.passage);
      const tokens = entry.passage.tokens;
      const { starts, items: itemsBefore } = tokenStarts(tokens);
      const wanted: Wanted[] = struck.flatMap((mark) => mark.runs.map((run) => ({ at: starts[mark.before]! + mark.inside, items: itemsBefore[mark.before]!, text: run.text, format: run.format })));
      let walk = $walk(element);
      const same = walk.drawn.length === wanted.length && walk.drawn.every((drawn, position) => stable([drawn.at, drawn.items, drawn.text, drawn.format]) === stable([wanted[position]!.at, wanted[position]!.items, wanted[position]!.text, wanted[position]!.format]));
      if (!same) {
        for (const drawn of walk.drawn) $lift(drawn.node);
        walk = $walk(element);
        for (const mark of [...wanted].reverse()) $strike(element, walk, mark);
        walk = $walk(element);
      }
      for (const mark of marked) {
        const [first, last] = [starts[mark.token]! + mark.start, starts[mark.token]! + mark.end];
        if (tokens[mark.token]!.atom !== null) continue;
        for (const leaf of walk.leaves) {
          if (!$isTextNode(leaf.node) || leaf.end <= first || leaf.start >= last) continue;
          marks.push({ key: leaf.node.getKey(), start: Math.max(first, leaf.start) - leaf.start, end: Math.min(last, leaf.end) - leaf.start, change: mark.change });
        }
      }
    });

    // Removed passages: left alone where they already read right, drawn again where they don't.
    const place = (start: number) => { const list: LexicalNode[] = []; for (let index = start + 1; index < children.length && !inCopy.has(index); index += 1) list.push(children[index]!); return list; };
    for (const start of [-1, ...now.map((entry) => entry.index)]) {
      const have = place(start);
      const want = gone.get(start) ?? [];
      if (have.length === want.length && have.every((node, index) => reads(node) === words(want[index]!))) continue;
      for (const node of have) node.remove(true);
      let before: LexicalNode | null = start === -1 ? null : children[start]!;
      for (const json of want) {
        const node = $parseSerializedNode(json as unknown as SerializedLexicalNode);
        if (before) before.insertAfter(node, false);
        else if (root.getFirstChild()) root.getFirstChild()!.insertBefore(node, false);
        else root.append(node);
        before = node;
      }
    }
  }, { tag: DRAWING_TAG, discrete: true, skipTransforms: true });
  return joined(marks);
}

const reads = (node: LexicalNode): string => `${node.getType()}:${node.getTextContent().replace(/\n+/g, "\n")}`;
const words = (node: SerializedNode): string => {
  const text = (value: SerializedNode): string => (value.type === "text" ? String(value.text ?? "") : value.type === "linebreak" ? "\n" : (value.children ?? []).map(text).join(value.type === "list" ? "\n" : ""));
  return `${node.type}:${text(node).replace(/\n+/g, "\n")}`;
};

function struckNode(node: SerializedNode): SerializedNode {
  const strike = (value: SerializedNode): SerializedNode => (value.type === "text" ? { ...value, mode: "token", style: GONE } : { ...value, ...(value.children ? { children: value.children.filter((child) => child.type !== "inlineBlock").map(strike) } : {}) });
  return strike(node);
}

/** Remove a drawn node, leaving the cursor where it was. */
function $lift(node: TextNode) {
  const selection = $getSelection();
  if ($isRangeSelection(selection)) {
    const parent = node.getParentOrThrow();
    const index = node.getIndexWithinParent();
    for (const point of [selection.anchor, selection.focus]) {
      if (point.key !== node.getKey()) continue;
      const previous = node.getPreviousSibling();
      if ($isTextNode(previous)) point.set(previous.getKey(), previous.getTextContentSize(), "text");
      else point.set(parent.getKey(), index, "element");
    }
  }
  node.remove(true);
}

function $strike(element: ElementNode, walk: Walk, mark: Wanted) {
  const node = $createTextNode(mark.text).setMode("token").setStyle(STRUCK).setFormat(mark.format);
  const item = mark.items > 0 ? walk.items[mark.items - 1]! : null;
  const inItem = (leaf: Leaf) => !item || item.isParentOf(leaf.node);
  const leaf = [...walk.leaves].reverse().find((entry) => entry.start < mark.at && inItem(entry));
  if (!leaf || leaf.end < mark.at) {
    const parent = item ?? element;
    const first = parent.getFirstChild();
    if (first) first.insertBefore(node, false);
    else parent.append(node);
    return;
  }
  if (leaf.end === mark.at || !$isTextNode(leaf.node)) { leaf.node.insertAfter(node, false); return; }
  const [head] = leaf.node.splitText(mark.at - leaf.start);
  head!.insertAfter(node, false);
}

function joined(marks: SuggestionMark[]): SuggestionMark[] {
  const list: SuggestionMark[] = [];
  for (const mark of marks) {
    const last = list.at(-1);
    if (last && last.key === mark.key && last.change === mark.change && last.end === mark.start) last.end = mark.end;
    else if (mark.end > mark.start) list.push({ ...mark });
  }
  return list;
}

/** Step over struck words, so Delete and Backspace reach the next word that is really there. */
export function $skipStruck(backward: boolean): void {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  for (;;) {
    const { anchor } = selection;
    const node = anchor.getNode();
    let next: LexicalNode | null;
    if ($isTextNode(node) && isStruck(node.getStyle())) next = node;
    else if ($isTextNode(node)) next = backward ? (anchor.offset === 0 ? node.getPreviousSibling() : null) : anchor.offset === node.getTextContentSize() ? node.getNextSibling() : null;
    else next = $isElementNode(node) ? node.getChildAtIndex(backward ? anchor.offset - 1 : anchor.offset) : null;
    if (!$isTextNode(next) || !isStruck(next.getStyle())) return;
    const beyond = backward ? next.getPreviousSibling() : next.getNextSibling();
    if ($isTextNode(beyond)) selection.anchor.set(beyond.getKey(), backward ? beyond.getTextContentSize() : 0, "text");
    else selection.anchor.set(next.getParentOrThrow().getKey(), next.getIndexWithinParent() + (backward ? 0 : 1), "element");
    selection.focus.set(selection.anchor.key, selection.anchor.offset, selection.anchor.type);
  }
}

/* ------------------------------------------------------------------------- cursor */

type Spot = { passage: string; at: number; text: string };
type Caret = { anchor: Spot; focus: Spot } | null;


/** The cursor as a place in the words, not in the nodes, so it survives the words being redrawn. */
function readCaret(editor: LexicalEditor): Caret {
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return null;
    const spot = (point: PointType): Spot | null => {
      const node = point.getNode();
      const top = node.getTopLevelElement();
      if (!$isElementNode(top)) return null;
      const walk = $walk(top);
      const leaf = walk.leaves.find((entry) => entry.node.is(node));
      const drawn = walk.drawn.find((entry) => entry.node.is(node));
      let at = leaf ? leaf.start + point.offset : drawn?.at;
      if (at === undefined && $isElementNode(node)) at = walk.leaves.filter((entry) => { const child = node.getChildAtIndex(point.offset); return child ? entry.node.isBefore(child) : node.isParentOf(entry.node) || entry.node.isBefore(node); }).at(-1)?.end ?? 0;
      return at === undefined ? null : { passage: top.getKey(), at, text: cleanText(walk) };
    };
    const [anchor, focus] = [spot(selection.anchor), spot(selection.focus)];
    return anchor && focus ? { anchor, focus } : null;
  });
}

function placeCaret(editor: LexicalEditor, caret: Caret) {
  if (!caret) return;
  editor.update(() => {
    const selection = $getSelection()?.clone();
    if (!$isRangeSelection(selection)) return;
    const put = (point: PointType, spot: Spot) => {
      const top = $getNodeByKey(spot.passage);
      if (!$isElementNode(top) || !top.isAttached()) return;
      const walk = $walk(top);
      const at = carried(spot.text, cleanText(walk), spot.at);
      const leaf = walk.leaves.find((entry) => $isTextNode(entry.node) && entry.start <= at && at <= entry.end && (entry.end > at || !walk.leaves.some((other) => other.start === at && $isTextNode(other.node) && spot.at === 0)));
      if (leaf) point.set(leaf.node.getKey(), at - leaf.start, "text");
    };
    put(selection.anchor, caret.anchor);
    put(selection.focus, caret.focus);
    $setSelection(selection);
  }, { tag: DRAWING_TAG, discrete: true, skipTransforms: true });
}

/** An offset in some words, after the words changed around it. */
function carried(before: string, after: string, offset: number): number {
  let from = 0;
  let to = 0;
  for (const part of wordDiff(before, after)) {
    if (part.change === "added") { to += part.text.length; continue; }
    if (offset <= from + part.text.length) return part.change === "same" ? to + offset - from : to;
    from += part.text.length;
    if (part.change === "same") to += part.text.length;
  }
  return Math.min(to, after.length);
}
