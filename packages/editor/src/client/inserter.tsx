"use client";

import { ARTICLE_BLOCKS } from "@byline/article-body";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from "@byline/newsroom-ui/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@byline/newsroom-ui/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import type { LexicalEditor } from "@payloadcms/richtext-lexical/lexical";
import { Heading2, Heading3, List, ListOrdered, Pilcrow, Plus, Superscript, type LucideIcon } from "lucide-react";
import { cloneElement, useMemo, useRef, useState, type ReactElement } from "react";
import { flushSync } from "react-dom";
import { findInsertTools, insertToolGroups, type InsertTool, type InsertToolGroup } from "../insert-tools";
import { useCoarseLayout } from "./chrome";
import { useAnnounce, useOptionalEditorHost } from "./host";
import { BlockIcon } from "./icons";
import { insertReference, insertStoryBlock, insertTextBlock } from "./lexical";

const TEXT_ICONS: Record<Extract<InsertTool, { kind: "text" }>["text"], LucideIcon> = { paragraph: Pilcrow, h2: Heading2, h3: Heading3, bullet: List, number: ListOrdered };

function ToolIcon({ tool, className }: { tool: InsertTool; className?: string }) {
  if (tool.kind === "block") return <BlockIcon icon={ARTICLE_BLOCKS[tool.block].icon} className={className} />;
  if (tool.kind === "reference") return tool.reference === "source" ? <BlockIcon icon="source" className={className} /> : <Superscript aria-hidden="true" className={className} strokeWidth={1.75} />;
  const Icon = TEXT_ICONS[tool.text];
  return <Icon aria-hidden="true" className={className} strokeWidth={1.75} />;
}

/** Suggesting covers words; blocks are changed in Writing, so their tools are put away. */
export function useWordsOnly(): boolean {
  const collaboration = useOptionalEditorHost()?.collaboration;
  return typeof collaboration === "object" && collaboration?.wordsOnly === true;
}

/** The tools this writer may use here, before any search. */
export function useInsertToolGroups(): InsertToolGroup[] {
  // Hiding a tool is not security (the server restores what a writer may not change); it only avoids offering it.
  const privileged = useOptionalEditorHost()?.canUsePrivilegedBlocks === true;
  const wordsOnly = useWordsOnly();
  return useMemo(() => insertToolGroups({ privileged, wordsOnly }), [privileged, wordsOnly]);
}

/** Adds the tool where the writer is. `fromSlash`: typed as "/", which at the start of a line changes that line. */
export function runInsertTool(editor: LexicalEditor, tool: InsertTool, { fromSlash = false }: { fromSlash?: boolean } = {}): void {
  if (tool.kind === "block") insertStoryBlock(editor, tool.block);
  else if (tool.kind === "text") insertTextBlock(editor, tool.text, { convertLine: fromSlash });
  else insertReference(editor, tool.reference);
}

/** The rows, the same in "/" and the Add menu. Text tools take one line each; the rest say what they are for. */
export function InsertToolRows({ groups, onChoose }: { groups: InsertToolGroup[]; onChoose: (tool: InsertTool) => void }) {
  return groups.map((group) => (
    <CommandGroup key={group.id} heading={group.label}>
      {group.tools.map((tool) => (
        <CommandItem key={tool.key} value={tool.key} onSelect={() => onChoose(tool)} className={tool.description ? "items-start gap-3 py-2" : "gap-3 py-2"} data-insert-tool={tool.key} data-block-type={tool.kind === "block" ? tool.block : undefined}>
          <ToolIcon tool={tool} className={tool.description ? "mt-0.5 size-4 shrink-0" : "size-4 shrink-0"} />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="font-medium">{tool.label}</span>
            {tool.description ? <span className="text-xs text-muted-foreground">{tool.description}</span> : null}
          </span>
          {tool.hint ? <CommandShortcut aria-hidden="true" className="tracking-normal any-pointer-coarse:hidden">{tool.hint}</CommandShortcut> : null}
        </CommandItem>
      ))}
    </CommandGroup>
  ));
}

/** The Add menu's searchable list. "/" (`slash.tsx`) is the same rows and search, with the story as its search field. */
export function InserterCommand({ onChoose }: { onChoose: (tool: InsertTool) => void }) {
  const all = useInsertToolGroups();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState("");
  const groups = useMemo(() => findInsertTools(all, query), [all, query]);
  const search = (value: string) => {
    setQuery(value);
    setActive(findInsertTools(all, value)[0]?.tools[0]?.key ?? "");
  };
  return (
    <Command loop shouldFilter={false} value={active} onValueChange={setActive} className="byline-inserter">
      <CommandInput value={query} onValueChange={search} placeholder="Find a tool: heading, photo, quote…" aria-label="Find a story tool" />
      <CommandList className="max-h-[min(60dvh,26rem)]">
        <CommandEmpty>No tool by that name.</CommandEmpty>
        <InsertToolRows groups={groups} onChoose={onChoose} />
      </CommandList>
    </Command>
  );
}

/** Opens the Add menu from any trigger and inserts the chosen tool where the writer is. On touch or a narrow screen it is a bottom Sheet. */
export function AddBlockMenu({ editor, trigger, align = "start" }: { editor: LexicalEditor; trigger: ReactElement; align?: "start" | "center" | "end" }) {
  const coarse = useCoarseLayout();
  const announce = useAnnounce();
  const [open, setOpen] = useState(false);
  // A text tool puts the writer back in the story, a reference opens its own note: neither returns to the "+".
  const keepFocus = useRef(false);
  const onOpenChange = (next: boolean) => {
    if (next) keepFocus.current = false;
    setOpen(next);
  };
  const choose = (tool: InsertTool) => {
    keepFocus.current = tool.kind !== "block";
    // Closed first, so the menu's focus trap is gone; still inside the tap, so a phone keeps its keyboard up.
    flushSync(() => setOpen(false));
    runInsertTool(editor, tool);
    if (tool.kind === "text") editor.focus();
    announce(`${tool.label} added.`);
  };
  const finalFocus = () => !keepFocus.current;
  if (coarse) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        {cloneElement(trigger as ReactElement<{ onClick?: () => void }>, { onClick: () => onOpenChange(true) })}
        <SheetContent side="bottom" className="max-h-[85dvh] gap-0 p-0" finalFocus={finalFocus}>
          <SheetHeader className="border-b px-4 py-3">
            <SheetTitle>Add to the story</SheetTitle>
            <SheetDescription>Choose a tool. It goes where you were writing.</SheetDescription>
          </SheetHeader>
          <InserterCommand onChoose={choose} />
        </SheetContent>
      </Sheet>
    );
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align={align} className="w-80 p-0" finalFocus={finalFocus}>
        <InserterCommand onChoose={choose} />
      </PopoverContent>
    </Popover>
  );
}

/** The always-visible Add button under the story (sticky on touch, so insertion never needs hover or "/"). */
export function AddBlockBar({ editor }: { editor: LexicalEditor }) {
  return (
    <div className="byline-add-bar" contentEditable={false}>
      <AddBlockMenu
        editor={editor}
        trigger={
          <Button type="button" variant="outline" size="sm" className="byline-add-bar-button" onMouseDown={(event) => event.preventDefault()}>
            <Plus />
            Add photo, quote, facts…
          </Button>
        }
      />
      <span className="byline-add-bar-hint">or type <kbd>/</kbd> in the story</span>
    </div>
  );
}
