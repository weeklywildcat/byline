import { $isElementNode, $isTextNode, type ElementNode, type LexicalNode, type TextNode } from "@payloadcms/richtext-lexical/lexical";
import type { Passage } from "../passages";

/**
 * Places in a passage's words, whatever nodes happen to hold them: the
 * common language of suggestions, comments and cursors on the canvas
 * (docs/collaborative-writing.md#suggesting).
 */

/** Marks a struck-through node (`struck`), or a whole removed passage (`gone`). A style, so no new node type reaches Payload. */
export const SUGGESTION_STYLE = "--byline-suggested";
export const STRUCK = `${SUGGESTION_STYLE}: struck;`;
export const GONE = `${SUGGESTION_STYLE}: gone;`;

export const isStruck = (style: unknown) => typeof style === "string" && style.includes(SUGGESTION_STYLE);

export type Leaf = { node: LexicalNode; start: number; end: number };
export type Drawn = { node: TextNode; at: number; items: number; text: string; format: number };
export type Walk = { leaves: Leaf[]; items: ElementNode[]; drawn: Drawn[] };

/** A passage's text as positions: every character counts one, anything else inline counts one, a list item is numbered. */
export function $walk(passage: ElementNode): Walk {
  const walk: Walk = { leaves: [], items: [], drawn: [] };
  let at = 0;
  const visit = (element: ElementNode) => {
    for (const child of element.getChildren()) {
      if ($isTextNode(child) && isStruck(child.getStyle())) walk.drawn.push({ node: child, at, items: walk.items.length, text: child.getTextContent(), format: child.getFormat() });
      else if ($isElementNode(child)) {
        if (child.getType() === "listitem" && !(child.getChildrenSize() === 1 && child.getFirstChild()?.getType() === "list")) walk.items.push(child);
        visit(child);
      } else {
        const size = $isTextNode(child) && child.getType() === "text" ? child.getTextContentSize() : 1;
        walk.leaves.push({ node: child, start: at, end: at + size });
        at += size;
      }
    }
  };
  visit(passage);
  return walk;
}

/** What a passage says, one character per position. */
export const cleanText = (walk: Walk) => walk.leaves.map((leaf) => ($isTextNode(leaf.node) ? leaf.node.getTextContent() : "\uFFFC")).join("");

/** Where each token starts in those positions, and how many list items begin before it. */
export function tokenStarts(tokens: Passage["tokens"]): { starts: number[]; items: number[] } {
  const starts: number[] = [];
  const items: number[] = [];
  let at = 0;
  let count = 0;
  for (const token of tokens) {
    starts.push(at);
    items.push(count);
    if (token.item !== null) count += 1;
    else at += token.atom !== null ? 1 : token.text.length;
  }
  return { starts: [...starts, at], items: [...items, count] };
}
