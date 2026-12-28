"use client";

import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@byline/newsroom-ui/ui/tabs";
import { useElementWidth } from "@byline/newsroom-ui/lib/hooks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { StoryNotes } from "../../newsroom/story-notes";
import { getJson } from "../story/api";
import { WRITING_PANELS, type WritingPanel } from "../story/story-view";
import type { StoryScreenContext } from "../story/StoryScreen";
import { reveal, useCanvasMarks, type Active } from "./canvas-marks";
import { CommentsPane, type CommentTarget, type Thread } from "./CommentsPane";
import { DraftsPane } from "./DraftsPane";
import { draftCommentsKey, useStoryCollab } from "./StoryCollab";
import { SuggestionsPane, type PaneContext } from "./SuggestionsPane";

/** Room for a comfortable story column and the panel beside it; below this the panel is a Sheet. */
const BESIDE = 960;
const LABELS: Record<WritingPanel, string> = { suggestions: "Suggestions", comments: "Comments", drafts: "Drafts" };
const NO_THREADS: Thread[] = [];
const NO_SUGGESTIONS: never[] = [];

/** The article, and what people say about it beside it, when a Story is written together (docs/collaborative-writing.md#the-story-screen). */
export function WritingSurface({ context, children }: { context: StoryScreenContext; children: ReactNode }) {
  const collab = useStoryCollab();
  // The article keeps its place in the tree either way: moving it would remount the editor.
  const on = collab?.session?.enabled === true;
  const [frame, width] = useElementWidth<HTMLDivElement>();
  const beside = width >= BESIDE;
  return <div ref={frame} className="flex w-full items-start justify-center gap-4" data-writing-surface="" data-beside={on && beside && collab.panel !== null ? "" : undefined}>
    <div className="flex min-w-0 flex-1 flex-col gap-8">
      {on ? <AlternativeBanner /> : null}
      {children}
    </div>
    {on ? <Panel context={context} beside={beside} /> : null}
  </div>;
}

function AlternativeBanner() {
  const collab = useStoryCollab()!;
  const [busy, setBusy] = useState(false);
  if (!collab.alternative) return null;
  const back = async () => {
    setBusy(true);
    try { await collab.openAlternative(null); } catch (error) { toast.error((error as Error).message); } finally { setBusy(false); }
  };
  return <div className="mx-auto flex w-full max-w-[760px] flex-wrap items-center justify-between gap-2 rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm text-blue-950 max-md:mx-4 max-md:w-auto dark:border-blue-800 dark:bg-blue-950 dark:text-blue-100" role="status" data-alternative-banner="">
    <p className="min-w-0 [overflow-wrap:anywhere]">You’re in the alternative draft <strong>{collab.alternative.name}</strong>. The story’s own draft doesn’t change.</p>
    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={() => void back()}>Back to the story’s draft</Button>
  </div>;
}

function Panel({ context, beside }: { context: StoryScreenContext; beside: boolean }) {
  const collab = useStoryCollab()!;
  const cache = useQueryClient();
  const storyId = Number(context.storyId);
  const { panel, setPanel, canvas, alternative } = collab;
  const generation = collab.session?.enabled ? collab.session.generation : null;
  const [active, setActive] = useState<Active>(null);
  const [resolved, setResolved] = useState(false);
  const [target, setTarget] = useState<CommentTarget | null>(null);
  const notes = useQuery({ queryKey: [...draftCommentsKey(storyId), resolved], queryFn: () => getJson<StoryNotes>(context.api, `/byline/stories/${storyId}/notes?draft=1&resolved=${resolved ? 1 : 0}`) });
  const threads = notes.data?.threads ?? NO_THREADS;
  // Suggesting and Viewing already show the changes in the text; Writing marks where they are.
  const marked = useMemo(() => (collab.mode === "writing" && !alternative ? (collab.suggestions?.suggestions ?? NO_SUGGESTIONS).filter((entry) => entry.status === "pending" || entry.status === "conflicted") : NO_SUGGESTIONS), [alternative, collab.mode, collab.suggestions]);
  const anchored = useMemo(() => threads.filter((thread) => thread.anchor && (thread.alternative ?? null) === (alternative?.id ?? null)), [alternative, threads]);
  const marks = useCanvasMarks({
    canvas, generation, suggestions: marked, notes: anchored, active,
    onPick: (picked) => { setActive(picked); setPanel(picked.kind === "comment" ? "comments" : "suggestions"); }
  });
  useFollow();

  // "Comment" beside the selected words.
  const asked = useRef(collab.commentRequest);
  useEffect(() => {
    if (asked.current === collab.commentRequest) return;
    asked.current = collab.commentRequest;
    const selection = canvas?.selection();
    if (selection) setTarget({ kind: "words", selection });
  }, [canvas, collab.commentRequest]);

  // "Show in Write" on a comment in Plan: its card, then its words once they are on screen.
  const { shownComment } = collab;
  const sought = useRef<number | null>(null);
  useEffect(() => {
    if (!shownComment) return;
    sought.current = shownComment.id;
    setResolved(shownComment.resolved);
    setActive({ kind: "comment", id: shownComment.id });
  }, [shownComment]);
  useEffect(() => {
    if (panel !== "comments" || !canvas || sought.current === null || !threads.some((thread) => thread.id === sought.current)) return undefined;
    // After the workspace has put its own scroll position back.
    const frame = requestAnimationFrame(() => {
      if (sought.current !== null) marks.reveal({ kind: "comment", id: sought.current });
      sought.current = null;
    });
    return () => cancelAnimationFrame(frame);
  }, [canvas, marks, panel, shownComment, threads]);

  const pane: PaneContext = { api: context.api, admin: context.admin, storyId, timeZone: context.timeZone, active, marks, setActive: (next) => { setActive(next); if (next) setPanel(next.kind === "comment" ? "comments" : "suggestions"); } };
  const counts: Record<WritingPanel, number> = { suggestions: collab.suggestions?.open ?? 0, comments: resolved ? 0 : threads.length, drafts: 0 };
  const close = () => { setPanel(null); setActive(null); };
  const body = <Tabs value={panel ?? "suggestions"} onValueChange={(next) => setPanel(next as WritingPanel)} className="min-h-0 flex-1 gap-3">
    <TabsList variant="line" aria-label="Beside the article" className="w-full justify-start">
      {WRITING_PANELS.map((value) => <TabsTrigger key={value} value={value} data-writing-panel-tab={value}>{LABELS[value]}{counts[value] ? <Badge variant="secondary" className="ml-1 tabular-nums">{counts[value]}</Badge> : null}</TabsTrigger>)}
    </TabsList>
    <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-4">
      <TabsContent value="suggestions"><SuggestionsPane context={pane} onDiscuss={(suggestion) => { setTarget({ kind: "suggestion", suggestion }); setPanel("comments"); }} /></TabsContent>
      <TabsContent value="comments"><CommentsPane context={pane} threads={threads} pending={notes.isPending} failed={notes.isError} resolved={resolved} setResolved={setResolved} target={target} setTarget={setTarget} onChange={() => { void cache.invalidateQueries({ queryKey: draftCommentsKey(storyId) }); void cache.invalidateQueries({ queryKey: ["byline", "story-notes", storyId] }); }} /></TabsContent>
      <TabsContent value="drafts"><DraftsPane context={pane} /></TabsContent>
    </div>
  </Tabs>;

  if (!beside) return <Sheet open={panel !== null} onOpenChange={(open) => { if (!open) close(); }}>
    <SheetContent side="right" className="gap-3 px-3 data-[side=right]:w-full data-[side=right]:sm:max-w-md" data-writing-panel="sheet">
      <SheetHeader className="p-0 pt-3 pr-10"><SheetTitle>Beside the article</SheetTitle><SheetDescription className="sr-only">Suggestions, comments and alternative drafts for this story.</SheetDescription></SheetHeader>
      {body}
    </SheetContent>
  </Sheet>;
  if (panel === null) return null;
  return <aside className="mr-4 w-[21rem] shrink-0 self-stretch border-l pl-4" aria-label="Beside the article" data-writing-panel="beside">
    {/* As tall as what is in it, so it stays in view beside a short article too. */}
    <div className="sticky top-[calc(var(--byline-safe-top)+4.5rem)] flex max-h-[calc(100dvh-6rem)] flex-col gap-2">
      <div className="flex justify-end"><Button type="button" size="icon-xs" variant="ghost" aria-label="Close this panel" onClick={close}><X aria-hidden="true" /></Button></div>
      {body}
    </div>
  </aside>;
}

/** Keeps the passage a colleague is in on screen, until this person scrolls, types or stops it. */
function useFollow() {
  const { collaborators, following, follow, canvas } = useStoryCollab()!;
  const person = following === null ? undefined : collaborators.find((entry) => entry.clientId === following);
  const passage = person?.passage ?? null;
  const gone = following !== null && !person;
  useEffect(() => { if (gone) follow(null); }, [follow, gone]);
  useEffect(() => {
    if (following === null) return undefined;
    const stop = () => follow(null);
    const events = ["wheel", "touchmove", "keydown"] as const;
    for (const name of events) window.addEventListener(name, stop, { passive: true });
    return () => { for (const name of events) window.removeEventListener(name, stop); };
  }, [follow, following]);
  useEffect(() => {
    const element = passage ? canvas?.element(passage) : null;
    if (!element || !person) return undefined;
    reveal(element);
    element.classList.add("byline-followed-passage");
    element.style.setProperty("--byline-follow", person.color);
    return () => { element.classList.remove("byline-followed-passage"); element.style.removeProperty("--byline-follow"); };
  }, [canvas, passage, person?.color]); // eslint-disable-line react-hooks/exhaustive-deps
}
