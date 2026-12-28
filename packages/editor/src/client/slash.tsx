"use client";

import { Command, CommandList } from "@byline/newsroom-ui/ui/command";
import { Popover, PopoverContent } from "@byline/newsroom-ui/ui/popover";
import {
  $getNodeByKey,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  BLUR_COMMAND,
  COMMAND_PRIORITY_HIGH,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor
} from "@payloadcms/richtext-lexical/lexical";
import { useLexicalComposerContext } from "@payloadcms/richtext-lexical/lexical/react/LexicalComposerContext";
import { useLexicalEditable } from "@payloadcms/richtext-lexical/lexical/react/useLexicalEditable";
import { mergeRegister } from "@payloadcms/richtext-lexical/lexical/utils";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { findInsertTools, type InsertTool } from "../insert-tools";
import { useAnnounce } from "./host";
import { InsertToolRows, runInsertTool, useInsertToolGroups } from "./inserter";

/** A "/" at the start of a word, and the letters typed after it. */
const TRIGGER = /(?:^|[\s(])\/([^\s/.,+*?$@|#{}()^\-[\]\\!%'"~=<>_:;]{0,75})$/;

const ABOVE_OR_BELOW = { side: "flip", align: "shift", fallbackAxisSide: "none" } as const;

type Match = { node: string; start: number; query: string };

/** The slash query the caret is at the end of, if any. */
function readMatch(editor: LexicalEditor): Match | null {
  const root = editor.getRootElement();
  if (!root || !editor.isEditable() || !root.contains(root.ownerDocument.activeElement)) return null;
  return editor.getEditorState().read(() => {
    const selection = $getSelection();
    if (!$isRangeSelection(selection) || !selection.isCollapsed() || selection.anchor.type !== "text") return null;
    const node = selection.anchor.getNode();
    if (!$isTextNode(node) || !node.isSimpleText()) return null;
    const query = TRIGGER.exec(node.getTextContent().slice(0, selection.anchor.offset))?.[1];
    return query === undefined ? null : { node: node.getKey(), start: selection.anchor.offset - query.length - 1, query };
  });
}

/**
 * "/" in the story: the Add menu's own rows and search, opened at the caret
 * with what is typed after the slash as the query. Focus never leaves the
 * story, so the arrow keys, Enter, Tab and Escape are taken from Lexical while
 * the menu is open. Payload's own slash menu is emptied in `feature.tsx`.
 */
export function SlashMenuPlugin() {
  const [editor] = useLexicalComposerContext();
  const editable = useLexicalEditable();
  const announce = useAnnounce();
  const all = useInsertToolGroups();
  const [match, setMatch] = useState<Match | null>(null);
  // Escape puts this slash away for good: typing on does not bring the menu back.
  const dismissed = useRef<string | null>(null);

  useEffect(() => mergeRegister(
    editor.registerUpdateListener(() => {
      const next = readMatch(editor);
      const place = next && `${next.node}:${next.start}`;
      if (place !== dismissed.current) dismissed.current = null;
      const shown = place && place === dismissed.current ? null : next;
      setMatch((current) => (current && shown && current.node === shown.node && current.start === shown.start && current.query === shown.query ? current : shown));
    }),
    editor.registerCommand(BLUR_COMMAND, () => {
      setMatch(null);
      return false;
    }, COMMAND_PRIORITY_HIGH)
  ), [editor]);

  const groups = useMemo(() => (match ? findInsertTools(all, match.query) : []), [all, match]);
  const tools = useMemo(() => groups.flatMap((group) => group.tools), [groups]);
  const [highlighted, setHighlighted] = useState<{ match: Match | null; key: string }>({ match: null, key: "" });
  // A new query starts again from its best answer.
  const active = highlighted.match === match && tools.some((tool) => tool.key === highlighted.key) ? highlighted.key : tools[0]?.key ?? "";
  const open = editable && match !== null && tools.length > 0;

  const dismiss = useCallback(() => {
    if (match) dismissed.current = `${match.node}:${match.start}`;
    setMatch(null);
  }, [match]);

  const choose = useCallback((tool: InsertTool) => {
    if (!match) return;
    setMatch(null);
    // After the key press or click that chose it: Lexical is still inside that update.
    setTimeout(() => {
      editor.update(() => {
        const node = $getNodeByKey(match.node);
        if ($isTextNode(node)) node.spliceText(match.start, match.query.length + 1, "", true);
      }, { discrete: true });
      runInsertTool(editor, tool, { fromSlash: true });
      announce(`${tool.label} added.`);
    }, 0);
  }, [announce, editor, match]);

  useEffect(() => {
    if (!open) return;
    const take = (event: KeyboardEvent | null) => {
      event?.preventDefault();
      event?.stopImmediatePropagation();
    };
    const step = (by: number) => (event: KeyboardEvent) => {
      take(event);
      const index = tools.findIndex((tool) => tool.key === active);
      setHighlighted({ match, key: tools[(index + by + tools.length) % tools.length]!.key });
      return true;
    };
    const pick = (event: KeyboardEvent | null) => {
      const tool = tools.find(({ key }) => key === active);
      if (!tool || event?.shiftKey) return false;
      take(event);
      choose(tool);
      return true;
    };
    return mergeRegister(
      editor.registerCommand(KEY_ARROW_DOWN_COMMAND, step(1), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ARROW_UP_COMMAND, step(-1), COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ENTER_COMMAND, pick, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_TAB_COMMAND, pick, COMMAND_PRIORITY_HIGH),
      editor.registerCommand(KEY_ESCAPE_COMMAND, (event) => {
        take(event);
        dismiss();
        return true;
      }, COMMAND_PRIORITY_HIGH)
    );
  }, [active, choose, dismiss, editor, match, open, tools]);

  // Where the "/" is on screen, read afresh each time so the menu follows scrolling and reflow.
  const node = match?.node;
  const start = match?.start;
  const anchor = useMemo(() => ({
    contextElement: editor.getRootElement() ?? undefined,
    getBoundingClientRect: () => {
      const text = node === undefined ? null : editor.getElementByKey(node)?.firstChild;
      if (!text || start === undefined || start >= (text.textContent?.length ?? 0)) return new DOMRect();
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + 1);
      return range.getBoundingClientRect();
    }
  }), [editor, node, start]);

  // Opening under a resting pointer is not choosing: rows follow it only once it moves, so Enter keeps the best answer.
  const rested = useRef<string | null>(null);
  useEffect(() => {
    if (!open) rested.current = null;
  }, [open]);
  const ignoreResting = (event: PointerEvent) => {
    const at = `${event.clientX},${event.clientY}`;
    rested.current ??= at;
    if (rested.current === at) event.stopPropagation();
  };

  return (
    <Popover open={open} onOpenChange={(next) => { if (!next) dismiss(); }}>
      <PopoverContent
        anchor={anchor}
        align="start"
        sideOffset={6}
        collisionPadding={8}
        // Above or below the line, shorter if it must be: never beside it, over the words.
        collisionAvoidance={ABOVE_OR_BELOW}
        initialFocus={false}
        finalFocus={false}
        role="presentation"
        className="w-80 p-0"
        data-byline-chrome=""
        data-slash-menu=""
        onMouseDown={(event) => event.preventDefault()}
        onPointerMoveCapture={ignoreResting}
      >
        <Command label="Add to the story" shouldFilter={false} value={active} onValueChange={(key) => setHighlighted({ match, key })} className="byline-inserter">
          <CommandList className="max-h-[min(calc(var(--available-height)-0.5rem),60dvh,26rem)]">
            <InsertToolRows groups={groups} onChoose={choose} />
          </CommandList>
          <ActiveOption editor={editor} active={active} />
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/** Tells a screen reader which row is highlighted while focus stays in the story. */
function ActiveOption({ editor, active }: { editor: LexicalEditor; active: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const root = editor.getRootElement();
    const menu = marker.current?.closest("[data-slash-menu]");
    const list = menu?.querySelector("[role=listbox]")?.id;
    const option = menu?.querySelector(`[data-insert-tool="${active}"]`)?.id;
    if (!root || !list || !option) return;
    const wanted = { "aria-controls": list, "aria-activedescendant": option };
    const apply = () => {
      for (const [name, value] of Object.entries(wanted)) if (root.getAttribute(name) !== value) root.setAttribute(name, value);
    };
    apply();
    // Payload's own (empty) menu writes the same attributes when it opens a moment later.
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributeFilter: Object.keys(wanted) });
    return () => {
      observer.disconnect();
      for (const name of Object.keys(wanted)) root.removeAttribute(name);
    };
  }, [active, editor]);
  return <span ref={marker} hidden />;
}
