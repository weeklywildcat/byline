import { $getNodeByKey, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, type LexicalEditor, type PointType } from "@payloadcms/richtext-lexical/lexical";
import { toPassage, type Passage, type SerializedNode } from "../passages";

/**
 * What is on the article canvas, for the page around it: where a passage and
 * its words are on screen, and what is selected. Suggestions and comments
 * name passages by the shared draft's ids and words by position, never by
 * editor nodes, so they mean the same in everyone's browser.
 */
export type CanvasPassage = { id: string; text: string; passage: Passage };
export type CanvasSelection = { passage: string; before: string; start: number; end: number; quote: string };
export type StoryCanvas = {
  passages: () => CanvasPassage[];
  /** The words from `start` to `end` of a passage as a DOM range, or null when they aren't there. */
  range: (id: string, start: number, end: number) => Range | null;
  element: (id: string) => HTMLElement | null;
  /** The selected words, when they are within one passage. */
  selection: () => CanvasSelection | null;
  /** Someone else's cursor on the page, to scroll to. */
  cursor: (clientId: number) => HTMLElement | null;
  /** Called after the words or the selection change. */
  subscribe: (listener: () => void) => () => void;
  focus: () => void;
};

type Spots = Pick<typeof import("../collab"), "$walk" | "cleanText" | "withoutStruck" | "withoutSyncState">;

export function storyCanvas(editor: LexicalEditor, { $walk, cleanText, withoutStruck, withoutSyncState }: Spots, places: () => Array<{ id: string; key: string }>, cursor: StoryCanvas["cursor"]): StoryCanvas {
  const keyOf = (id: string) => places().find((entry) => entry.id === id)?.key ?? null;
  const walkOf = (key: string) => { const node = $getNodeByKey(key); return $isElementNode(node) ? $walk(node) : null; };
  return {
    passages: () => {
      const at = places();
      const state = editor.getEditorState();
      return state.read(() => {
        const json = new Map((state.toJSON().root.children as unknown as SerializedNode[]).map((child, index) => [index, child]));
        return at.flatMap(({ id, key }) => {
          const node = $getNodeByKey(key);
          const child = node ? json.get(node.getIndexWithinParent()) : undefined;
          const clean = child ? withoutStruck(withoutSyncState(child)) : null;
          const walk = walkOf(key);
          return clean ? [{ id, text: walk ? cleanText(walk) : "", passage: toPassage(clean) }] : [];
        });
      });
    },
    range: (id, start, end) => {
      const key = keyOf(id);
      if (key === null) return null;
      const ends = editor.getEditorState().read(() => {
        const leaves = walkOf(key)?.leaves ?? [];
        const first = leaves.find((leaf) => $isTextNode(leaf.node) && leaf.start <= start && (leaf.end > start || (start === end && leaf.end === start)));
        const last = [...leaves].reverse().find((leaf) => $isTextNode(leaf.node) && leaf.end >= end && (leaf.start < end || leaf.start === start));
        return first && last ? [{ key: first.node.getKey(), offset: start - first.start }, { key: last.node.getKey(), offset: end - last.start }] as const : null;
      });
      const [from, to] = ends?.map((point) => ({ text: textOf(editor.getElementByKey(point.key)), offset: point.offset })) ?? [];
      if (!from?.text || !to?.text || from.offset > from.text.length || to.offset > to.text.length || to.offset < 0) return null;
      const range = document.createRange();
      range.setStart(from.text, from.offset);
      range.setEnd(to.text, to.offset);
      return range;
    },
    element: (id) => { const key = keyOf(id); return key === null ? null : editor.getElementByKey(key); },
    selection: () => {
      const at = new Map(places().map((entry) => [entry.key, entry.id]));
      return editor.getEditorState().read(() => {
        const selection = $getSelection();
        if (!$isRangeSelection(selection) || selection.isCollapsed()) return null;
        const top = selection.anchor.getNode().getTopLevelElement();
        const id = top ? at.get(top.getKey()) : undefined;
        if (!$isElementNode(top) || !id || !top.is(selection.focus.getNode().getTopLevelElement())) return null;
        const walk = $walk(top);
        const spot = (point: PointType) => {
          const node = point.getNode();
          const leaf = walk.leaves.find((entry) => entry.node.is(node));
          if (leaf) return leaf.start + point.offset;
          const drawn = walk.drawn.find((entry) => entry.node.is(node));
          if (drawn) return drawn.at;
          const child = $isElementNode(node) ? node.getChildAtIndex(point.offset) : null;
          return child ? walk.leaves.find((entry) => entry.node.is(child) || ($isElementNode(child) && child.isParentOf(entry.node)))?.start ?? 0 : walk.leaves.filter((entry) => $isElementNode(node) && node.isParentOf(entry.node)).at(-1)?.end ?? 0;
        };
        const [start, end] = [spot(selection.anchor), spot(selection.focus)].sort((a, b) => a - b) as [number, number];
        const before = cleanText(walk);
        return end > start ? { passage: id, before, start, end, quote: before.slice(start, end) } : null;
      });
    },
    cursor,
    subscribe: (listener) => editor.registerUpdateListener(listener),
    focus: () => editor.focus()
  };
}

const textOf = (element: HTMLElement | null): Text | null => {
  let node: Node | null = element;
  while (node && node.nodeType !== Node.TEXT_NODE) node = node.firstChild;
  return node as Text | null;
};

type Stretch = { element: HTMLElement | null; start: number; end: number };

/** Paint stretches of text without touching the document (CSS Custom Highlights). Browsers without them show no underline; the words and the panel are still there. */
export function highlight(name: string, stretches: readonly (Stretch | Range)[]): void {
  if (typeof Highlight === "undefined" || !CSS.highlights) return;
  const ranges: Range[] = [];
  for (const stretch of stretches) {
    if (stretch instanceof Range) { ranges.push(stretch); continue; }
    const text = textOf(stretch.element);
    if (!text) continue;
    const range = document.createRange();
    range.setStart(text, Math.min(stretch.start, text.length));
    range.setEnd(text, Math.min(stretch.end, text.length));
    ranges.push(range);
  }
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}

export function clearHighlight(name: string): void {
  if (typeof CSS !== "undefined" && CSS.highlights) CSS.highlights.delete(name);
}
