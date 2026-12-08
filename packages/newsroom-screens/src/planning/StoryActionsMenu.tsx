import { ArrowRightLeft, Check, ArrowUpRight, FilePen, FileText, MoreHorizontal, PanelRightOpen, Star } from "lucide-react";
import { Button, buttonVariants } from "@byline/newsroom-ui/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuLabel, ContextMenuRadioGroup, ContextMenuRadioItem, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger } from "@byline/newsroom-ui/ui/context-menu";
import { Drawer, DrawerClose, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle, DrawerTrigger } from "@byline/newsroom-ui/ui/drawer";
import { useAnyCoarsePointer } from "@byline/newsroom-ui/lib/hooks";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from "react";
import { movableWorkflowStatuses, type PlanningStory, type PlanningWorkflowStatus } from "../planning/planning-model";
import { useStoryStars } from "../story/story-stars";
import { useStoryIntent } from "../story/StoryHoverCard";

export type StoryActionsMenuProps = {
  additionalActions?: Array<{ id: string; label: string; run: () => void }>;
  story: PlanningStory;
  statuses: PlanningWorkflowStatus[];
  /** Whether the viewer may move stories at all (the server decides; this keeps known-forbidden moves out of the menu). */
  canMove: boolean;
  disabled?: boolean;
  /** The same canonical workflow move drag-and-drop performs. */
  onMove: (story: PlanningStory, status: string) => void;
  workspaceUrl: (storyId: number) => string;
  className?: string;
  /** Compact surfaces (board cards) use the smaller trigger. */
  size?: "icon-sm" | "icon-xs";
};

/**
 * Where a story's menu can go. "Open story" is the host's Story screen (the
 * WordPress Story Workspace, the Payload Story screen). "Edit article" appears
 * only when the host edits the article somewhere else (Gutenberg); a host whose
 * Story screen is also its editor never shows two links to one place.
 * Preview appears only when the host has a real preview.
 */
export function storyDestinations(story: Pick<PlanningStory, "id" | "editUrl" | "previewUrl">, workspaceUrl: (storyId: number) => string) {
  const open = workspaceUrl(story.id);
  const sameAsOpen = (href: string) => {
    try {
      const base = typeof window === "undefined" ? "http://localhost/" : window.location.href;
      return new URL(href, base).href === new URL(open, base).href;
    } catch {
      return href === open;
    }
  };
  return {
    open,
    edit: story.editUrl && !sameAsOpen(story.editUrl) ? story.editUrl : null,
    preview: story.previewUrl || null
  };
}

function destinationActions(story: PlanningStory, workspaceUrl: StoryActionsMenuProps["workspaceUrl"]) {
  const { open, edit, preview } = storyDestinations(story, workspaceUrl);
  return [
    { href: open, label: "Open story", Icon: FileText },
    ...(edit ? [{ href: edit, label: "Edit article", Icon: FilePen }] : []),
    ...(preview ? [{ href: preview, label: "Preview", Icon: ArrowUpRight, newTab: true }] : [])
  ];
}

function destinationLink(href: string, newTab?: boolean) {
  return <a href={href} target={newTab ? "_blank" : undefined} rel={newTab ? "noopener noreferrer" : undefined} />;
}

/** Published comes from the publication state; it is never a stage to move to or from. Participants cannot move a story either. */
export const canMoveFromMenu = (story: PlanningStory, canMove: boolean) => canMove && story.canEditPlanning !== false && !story.publicationState.isPublished;

/**
 * Everything you can do with a story from a collection, as one menu: open it,
 * preview it, or move it to another workflow stage. Moving here is the
 * keyboard and touch equivalent of dragging a card.
 */
export function StoryActionsMenu({ story, statuses, canMove, disabled, onMove, workspaceUrl, className, size = "icon-sm", additionalActions }: StoryActionsMenuProps) {
  const stars = useStoryStars();
  const starred = stars?.ids.has(story.id) ?? false;
  const starLabel = starred ? "Unstar story" : "Star story";
  const title = story.title || "Untitled story";
  const movable = canMoveFromMenu(story, canMove);
  const stages = movableWorkflowStatuses(statuses);
  const destinations = destinationActions(story, workspaceUrl);
  const touch = useAnyCoarsePointer();
  const [open, setOpen] = useState(false);
  const trigger = <Button type="button" variant="ghost" size={size} className={cn("shrink-0", className)} disabled={disabled} aria-label={`Actions for ${title}`} data-story-actions={story.id} />;
  const triggerIcon = <MoreHorizontal aria-hidden="true" />;
  if (touch) return <Drawer open={open} onOpenChange={setOpen}>
    <DrawerTrigger render={trigger}>{triggerIcon}</DrawerTrigger>
    <DrawerContent>
      <DrawerHeader><DrawerTitle>Story actions</DrawerTitle><DrawerDescription>{title}</DrawerDescription></DrawerHeader>
      <div className="flex flex-col px-4 pb-2">
        {destinations.map(({ href, label, Icon, newTab }) => <a key={label} href={href} target={newTab ? "_blank" : undefined} rel={newTab ? "noopener noreferrer" : undefined}
          className={buttonVariants({ variant: "ghost", className: "w-full justify-start" })} onClick={() => setOpen(false)}>
          <Icon aria-hidden="true" />{label}{newTab ? <span className="sr-only"> (opens in a new tab)</span> : null}
        </a>)}
        {stars ? <DrawerClose render={<Button type="button" variant="ghost" className="w-full justify-start" />} disabled={!stars.ready || stars.busy} onClick={() => stars.toggle(story.id)}><Star aria-hidden="true" className={starred ? "fill-current text-amber-600" : undefined} />{starLabel}</DrawerClose> : null}
        {additionalActions?.map((action) => <DrawerClose key={action.id} render={<Button type="button" variant="ghost" className="w-full justify-start" />} onClick={action.run}>{action.label}</DrawerClose>)}
        {movable && stages.length ? <section aria-label="Move to" className="mt-2 border-t pt-2">
          <h3 className="px-2.5 py-1 text-sm font-medium">Move to</h3>
          {stages.map((stage) => {
            const current = stage.id === story.workflow.id;
            return <DrawerClose key={stage.id} render={<Button type="button" variant="ghost" className="w-full justify-start" aria-current={current || undefined} />}
              disabled={disabled} onClick={() => { if (!current) onMove(story, stage.id); }}>
              {stage.label}{current ? <Check className="ml-auto" aria-hidden="true" /> : null}
            </DrawerClose>;
          })}
        </section> : null}
      </div>
    </DrawerContent>
  </Drawer>;

  return <DropdownMenu>
    <DropdownMenuTrigger render={trigger}>{triggerIcon}</DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-52">
      <DropdownMenuGroup>
        {destinations.map(({ href, label, Icon, newTab }) => <DropdownMenuItem key={label} render={destinationLink(href, newTab)}><Icon aria-hidden="true" />{label}{newTab ? <span className="sr-only"> (opens in a new tab)</span> : null}</DropdownMenuItem>)}
      </DropdownMenuGroup>
      {movable && stages.length ? <>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger><ArrowRightLeft aria-hidden="true" />Move to</DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="min-w-44">
            <DropdownMenuRadioGroup value={story.workflow.id} onValueChange={(value) => { if (value && value !== story.workflow.id) onMove(story, String(value)); }}>
              {stages.map((stage) => <DropdownMenuRadioItem key={stage.id} value={stage.id}>{stage.label}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </> : null}
      {stars ? <DropdownMenuItem disabled={!stars.ready || stars.busy} onClick={() => stars.toggle(story.id)}><Star aria-hidden="true" className={starred ? "fill-current text-amber-600" : undefined} />{starLabel}</DropdownMenuItem> : null}
      {additionalActions?.map((a) => <DropdownMenuItem key={a.id} onClick={a.run}>{a.label}</DropdownMenuItem>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}


export type StoryContextMenuProps = StoryActionsMenuProps & {
  onOpenStory: (storyId: number) => void;
  children: ReactElement;
};

/**
 * Accelerator for Story rows and cards. It mirrors the visible three-dot menu
 * instead of replacing it: the visible button stays the discoverable path, and
 * this adds right-click, Control-click, touch-and-hold (Base UI's long press)
 * and the keyboard context-menu key. It is mounted for every input, because
 * long-press is how iOS/iPadOS users expect contextual menus to open; only
 * hover previews are gated on a hover-capable pointer.
 */
export function StoryContextMenu({ story, statuses, canMove, disabled, onMove, workspaceUrl, onOpenStory, children, additionalActions }: StoryContextMenuProps) {
  const stars = useStoryStars();
  const starred = stars?.ids.has(story.id) ?? false;
  const starLabel = starred ? "Unstar story" : "Star story";
  const title = story.title || "Untitled story";
  const intent = useStoryIntent(story.id);
  const movable = canMoveFromMenu(story, canMove);
  const stages = movableWorkflowStatuses(statuses);
  const destinations = destinationActions(story, workspaceUrl);
  // macOS Control-click is a secondary click even though the browser reports
  // the pointer button as primary. Base UI correctly opens the context menu on
  // the contextmenu event, but WebKit/Chromium can still dispatch a follow-up
  // click to the element underneath. Keep a short-lived guard so that follow-up
  // click cannot open Story Peek or navigate a nested control.
  const secondaryPressUntil = useRef(0);
  const markSecondaryPress = () => { secondaryPressUntil.current = performance.now() + 750; };
  const suppressSecondaryActivation = (event: ReactMouseEvent<HTMLElement>) => {
    if (event.ctrlKey || event.button !== 0 || performance.now() < secondaryPressUntil.current) {
      event.preventDefault();
      event.stopPropagation();
      secondaryPressUntil.current = 0;
    }
  };

  return <ContextMenu>
    <ContextMenuTrigger
      render={children}
      onPointerEnter={intent.onPointerEnter}
      onPointerLeave={intent.onPointerLeave}
      onFocus={intent.onFocus}
      onTouchStart={intent.onTouchStart}
      onPointerDownCapture={(event) => {
        if (event.button === 2 || (event.button === 0 && event.ctrlKey)) markSecondaryPress();
      }}
      onContextMenuCapture={markSecondaryPress}
      onClickCapture={suppressSecondaryActivation}
      onAuxClickCapture={suppressSecondaryActivation}
    />
    <ContextMenuContent className="w-56">
      <ContextMenuGroup>
        <ContextMenuLabel className="max-w-52 truncate">{title}</ContextMenuLabel>
        <ContextMenuSeparator />
        <ContextMenuItem disabled={disabled} onClick={() => onOpenStory(story.id)}><PanelRightOpen aria-hidden="true" />Quick view</ContextMenuItem>
        {destinations.map(({ href, label, Icon, newTab }) => <ContextMenuItem key={label} render={destinationLink(href, newTab)}><Icon aria-hidden="true" />{label}{newTab ? <span className="sr-only"> (opens in a new tab)</span> : null}</ContextMenuItem>)}
      </ContextMenuGroup>
      {movable && stages.length ? <>
        <ContextMenuSeparator />
        <ContextMenuSub>
          <ContextMenuSubTrigger disabled={disabled}><ArrowRightLeft aria-hidden="true" />Move to</ContextMenuSubTrigger>
          <ContextMenuSubContent className="min-w-44">
            <ContextMenuRadioGroup value={story.workflow.id} onValueChange={(value) => { if (value && value !== story.workflow.id) onMove(story, String(value)); }}>
              {stages.map((stage) => <ContextMenuRadioItem key={stage.id} value={stage.id}>{stage.label}</ContextMenuRadioItem>)}
            </ContextMenuRadioGroup>
          </ContextMenuSubContent>
        </ContextMenuSub>
      </> : null}
      {stars ? <ContextMenuItem disabled={!stars.ready || stars.busy} onClick={() => stars.toggle(story.id)}><Star aria-hidden="true" className={starred ? "fill-current text-amber-600" : undefined} />{starLabel}</ContextMenuItem> : null}
      {additionalActions?.map((a) => <ContextMenuItem key={a.id} onClick={a.run}>{a.label}</ContextMenuItem>)}
    </ContextMenuContent>
  </ContextMenu>;
}
