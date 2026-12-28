"use client";

import { $isBlockNode, INSERT_BLOCK_COMMAND, InlineBlockNode } from "@payloadcms/richtext-lexical/client";
import {
  $applyNodeReplacement,
  $createParagraphNode,
  $getNodeByKey,
  $getPreviousSelection,
  $getRoot,
  $getSelection,
  $insertNodes,
  $isElementNode,
  $isNodeSelection,
  $isRangeSelection,
  $setSelection,
  SKIP_DOM_SELECTION_TAG,
  type LexicalEditor,
  type LexicalNode
} from "@payloadcms/richtext-lexical/lexical";
import { $isListItemNode, INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND } from "@payloadcms/richtext-lexical/lexical/list";
import { $createHeadingNode } from "@payloadcms/richtext-lexical/lexical/rich-text";
import { $setBlocksType } from "@payloadcms/richtext-lexical/lexical/selection";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useLexicalEditable } from "@payloadcms/richtext-lexical/lexical/react/useLexicalEditable";
import type { ArticleBlockType } from "@byline/article-body";
import { useCallback, useSyncExternalStore } from "react";
import type { ReferenceTool, TextTool } from "../insert-tools";

/**
 * The Lexical block node is the only copy of a block's content. Block editors
 * read its fields and write them back with `node.setFields` inside ordinary
 * Lexical updates, so Payload's RichText field sees every change (and
 * autosaves it) and Lexical's own history undoes it. There is no second
 * document model and no per-block save.
 */

type Fields = Record<string, unknown>;

/**
 * Never tag these updates `history-merge`: Payload feeds its form from
 * Lexical's OnChangePlugin, which skips history-merge updates, so a merged
 * edit would never reach the form (and never autosave). Every write is an
 * ordinary update; undo is therefore per edit, not per typing burst.
 */
export function writeBlockFields(editor: LexicalEditor, nodeKey: string, update: (fields: Fields) => Fields): void {
  editor.update(
    () => {
      const node = $getNodeByKey(nodeKey);
      // `true`: the node keeps its form-state cache, so Payload does not refetch and remount the block.
      if ($isBlockNode(node)) node.setFields({ ...update(node.getFields() as Fields) } as never, true);
    },
    // Discrete: the input's value is the node's value, committed before React re-renders it.
    // SKIP_DOM_SELECTION: the caret stays in the block's own field.
    { discrete: true, tag: [SKIP_DOM_SELECTION_TAG] }
  );
}

/** A block node's stored fields, its editability, and the edits Byline's block chrome makes. */
export function useBlockNode(nodeKey: string) {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();
  const read = useCallback(() => editor.getEditorState().read(() => {
    const node = $getNodeByKey(nodeKey);
    return $isBlockNode(node) ? (node.getFields() as Fields) : null;
  }), [editor, nodeKey]);
  const fields = useSyncExternalStore(useCallback((listener) => editor.registerUpdateListener(listener), [editor]), read, read);
  const position = useSyncExternalStore(useCallback((listener) => editor.registerUpdateListener(listener), [editor]), useCallback(() => editor.getEditorState().read(() => {
    const node = $getNodeByKey(nodeKey);
    if (!node) return "none";
    const previous = node.getPreviousSibling() !== null;
    const next = node.getNextSibling() !== null;
    return previous && next ? "middle" : previous ? "last" : next ? "first" : "only";
  }), [editor, nodeKey]));

  const write = useCallback((update: (fields: Fields) => Fields) => {
    if (!editor.isEditable()) return;
    writeBlockFields(editor, nodeKey, update);
  }, [editor, nodeKey]);

  const remove = useCallback(() => {
    if (!editor.isEditable()) return;
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if (!node) return;
      // Leave the caret where the block was, so writing continues there.
      const next = node.getNextSibling() ?? node.getPreviousSibling();
      node.remove();
      if (next && "selectStart" in next) (next as LexicalNode & { selectStart: () => void }).selectStart();
      else if (!next) $getRoot().append($createParagraphNode()).selectEnd();
    });
  }, [editor, nodeKey]);

  const move = useCallback((direction: -1 | 1) => {
    if (!editor.isEditable()) return false;
    let moved = false;
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      const sibling = direction < 0 ? node?.getPreviousSibling() : node?.getNextSibling();
      if (!node || !sibling) return;
      if (direction < 0) sibling.insertBefore(node);
      else sibling.insertAfter(node);
      moved = true;
    }, { discrete: true });
    return moved;
  }, [editor, nodeKey]);

  return { editor, fields, editable, position, write, remove, move };
}

/** Puts the caret where a new tool goes: where it already is, after a selected block, or at the end of the story when nothing is selected. */
function $placeCaret(): void {
  const selection = $getSelection() ?? $getPreviousSelection();
  if ($isNodeSelection(selection)) {
    // A selected block: the new one goes right after it.
    const node = selection.getNodes()[0];
    const top = node ? (node.getParent() === $getRoot() ? node : node.getTopLevelElement() ?? node) : null;
    if (top) {
      const after = $createParagraphNode();
      top.insertAfter(after);
      after.select();
    }
  } else if (!$isRangeSelection(selection)) {
    const root = $getRoot();
    const last = root.getLastChild();
    // Insert into an empty last paragraph when there is one; otherwise add one at the end.
    if (last && last.getType() === "paragraph" && last.getTextContent() === "") (last as LexicalNode & { select: () => void }).select();
    else root.append($createParagraphNode()).selectEnd();
  } else if (!$getSelection()) $setSelection(selection.clone());
}

/**
 * Inserts a Byline block where the writer is. Insertion itself is Payload's
 * (`INSERT_BLOCK_COMMAND`), so every path creates identical nodes.
 */
export function insertStoryBlock(editor: LexicalEditor, type: ArticleBlockType, fields: Record<string, unknown> = {}): void {
  editor.update($placeCaret, { discrete: true });
  editor.dispatchCommand(INSERT_BLOCK_COMMAND, { ...fields, blockName: "", blockType: type } as never);
}

/**
 * Starts a heading, list or paragraph where the writer is. An empty line
 * becomes it; a line with words keeps them and the new one goes below, as a
 * block would. `convertLine` ("/" typed at the start of a line) changes that
 * line instead.
 */
export function insertTextBlock(editor: LexicalEditor, tool: TextTool, { convertLine = false }: { convertLine?: boolean } = {}): void {
  editor.update(() => {
    $placeCaret();
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return;
    const anchor = selection.anchor.getNode();
    const top = anchor.getTopLevelElement();
    if (!top) return;
    const line = [anchor, ...anchor.getParents()].find((node) => $isListItemNode(node) || node.is(top)) ?? top;
    const atStart = selection.isCollapsed() && selection.anchor.offset === 0 && (anchor.is(line) || anchor.is($isElementNode(line) ? line.getFirstDescendant() : null));
    const written = $isElementNode(line) && !line.isEmpty();
    if (written && !(convertLine && atStart)) {
      const below = $createParagraphNode();
      top.insertAfter(below);
      below.select();
    }
    if (tool === "bullet") editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
    else if (tool === "number") editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
    else $setBlocksType($getSelection(), () => (tool === "paragraph" ? $createParagraphNode() : $createHeadingNode(tool)));
  }, { discrete: true });
}

/** A 24-hex id, the shape Payload gives inline blocks it creates. */
function inlineBlockId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Puts a Footnote or Source reference after the claim it supports: at the caret, or after
 * the selected words (which stay; Payload's insert command would replace them). Byline
 * inserts the node itself rather than through Payload's command, which also opens Payload's
 * generic block drawer for a new inline block; the reference's own Popover opens instead
 * (`markCreated` in `feature.tsx`). With no caret yet, it follows the last words of the story.
 */
export function insertReference(editor: LexicalEditor, reference: ReferenceTool): void {
  editor.update(() => {
    const last = $getRoot().getLastChild();
    if (!$getSelection() && !$getPreviousSelection() && $isElementNode(last)) last.selectEnd();
    else $placeCaret();
    const selection = $getSelection();
    if (!$isRangeSelection(selection)) return;
    if (!selection.isCollapsed()) {
      const end = selection.isBackward() ? selection.anchor : selection.focus;
      selection.anchor.set(end.key, end.offset, end.type);
      selection.focus.set(end.key, end.offset, end.type);
    }
    const fields = { id: inlineBlockId(), blockName: "", blockType: reference, ...(reference === "source" ? { kind: "web" } : {}) };
    $insertNodes([$applyNodeReplacement(new InlineBlockNode({ fields: fields as never }))]);
  });
}

/** Whether the editor is editable now (false while another user holds the story's lock). */
export function useCanvasEditable(): boolean {
  return useLexicalEditable();
}

/** Inline blocks are told by node type, not `instanceof`, so a second copy of the Lexical modules cannot hide them. */
const $isInlineBlockNode = (node: LexicalNode | null | undefined): node is LexicalNode & { getFields: () => unknown; setFields: (fields: never, preventFormStateUpdate?: boolean) => void } => Boolean(node) && node!.getType() === "inlineBlock";

/** Every inline reference of one kind (footnote, source) in reading order. Numbers are never stored: they are positions in this list. */
function $inlineKeys(blockType: string): string[] {
  const keys: string[] = [];
  const visit = (node: LexicalNode) => {
    if ($isInlineBlockNode(node)) {
      if ((node.getFields() as Fields).blockType === blockType) keys.push(node.getKey());
      return;
    }
    if ($isElementNode(node)) node.getChildren().forEach(visit);
  };
  visit($getRoot());
  return keys;
}
const $footnoteKeys = () => $inlineKeys("footnote");

/**
 * One inline Source reference: its fields, its derived number (Sources number
 * independently of footnotes) and the edits it makes, as ordinary Lexical updates.
 */
export function useInlineSource(nodeKey: string) {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();
  const subscribe = useCallback((listener: () => void) => editor.registerUpdateListener(listener), [editor]);
  const read = useCallback(() => editor.getEditorState().read(() => {
    const node = $getNodeByKey(nodeKey);
    if (!$isInlineBlockNode(node)) return "null";
    return JSON.stringify({ fields: node.getFields(), number: $inlineKeys("source").indexOf(nodeKey) + 1 });
  }), [editor, nodeKey]);
  const json = useSyncExternalStore(subscribe, read, read);
  const state = json === "null" ? null : (JSON.parse(json) as { fields: Fields; number: number });
  const write = useCallback((patch: Fields) => {
    if (!editor.isEditable()) return;
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if ($isInlineBlockNode(node)) node.setFields({ ...(node.getFields() as Fields), ...patch } as never, true);
    }, { discrete: true, tag: [SKIP_DOM_SELECTION_TAG] });
  }, [editor, nodeKey]);
  const remove = useCallback(() => {
    if (!editor.isEditable()) return;
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
    });
  }, [editor, nodeKey]);
  return { editor, editable, fields: state?.fields ?? {}, number: state?.number ?? 0, write, remove };
}

/**
 * Returns the writer to the sentence after a Footnote or Source Popover closes:
 * the caret just after the reference (or where it was, when `remove` drops an
 * empty one) and focus in the story. Without it a reference opened by
 * inserting it hands focus back to the story with no caret, which Lexical puts
 * at the top of the article.
 */
export function returnToText(editor: LexicalEditor, nodeKey: string, { remove = false }: { remove?: boolean } = {}): void {
  if (!editor.isEditable()) return;
  editor.update(() => {
    const node = $getNodeByKey(nodeKey);
    if (!node) return;
    if (remove) {
      node.selectPrevious();
      node.remove();
    } else node.selectNext(0, 0);
  });
  editor.focus();
}

/** Why a SettingsSurface closed: an outside press leaves focus where the writer put it. */
export const closedInPlace = (details?: { reason?: string }) => details?.reason === "outside-press" || details?.reason === "focus-out";

/**
 * One footnote reference: its note, its derived number (the position among all
 * references in the story) and the edits it makes. Like a block, the node is
 * the only copy of its content and writes are ordinary Lexical updates, so
 * undo, autosave and history cover footnotes too.
 */
export function useFootnote(nodeKey: string) {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();
  const subscribe = useCallback((listener: () => void) => editor.registerUpdateListener(listener), [editor]);
  const read = useCallback(() => editor.getEditorState().read(() => {
    const node = $getNodeByKey(nodeKey);
    if (!$isInlineBlockNode(node)) return "null";
    const keys = $footnoteKeys();
    return JSON.stringify({ text: ((node.getFields() as Fields).text as string) ?? "", number: keys.indexOf(nodeKey) + 1 });
  }), [editor, nodeKey]);
  const json = useSyncExternalStore(subscribe, read, read);
  const state = json === "null" ? null : (JSON.parse(json) as { text: string; number: number });

  const write = useCallback((text: string) => {
    if (!editor.isEditable()) return;
    editor.update(() => {
      const node = $getNodeByKey(nodeKey);
      if ($isInlineBlockNode(node)) node.setFields({ ...(node.getFields() as Fields), text } as never, true);
    }, { discrete: true, tag: [SKIP_DOM_SELECTION_TAG] });
  }, [editor, nodeKey]);

  const remove = useCallback(() => {
    if (!editor.isEditable()) return;
    editor.update(() => {
      $getNodeByKey(nodeKey)?.remove();
    });
  }, [editor, nodeKey]);

  return { editor, editable, text: state?.text ?? "", number: state?.number ?? 0, write, remove };
}
