"use client";

import { useOptionalWorkspace } from "@byline/newsroom-screens/workspace/StoryWorkspace";
import { PeoplePicker } from "@byline/newsroom-screens/workspace/fields";
import { peopleOptions } from "@byline/newsroom-screens/workspace/workspace-model";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import type { CanvasSelection } from "@byline/editor/client";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { AtSign, Check, MessageSquarePlus, Quote, RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { StoryNotes } from "../../newsroom/story-notes";
import type { SuggestionView } from "../../writing/suggestions";
import { CommentAttribution } from "../activity/CommentAttribution";
import { patchJson, postJson } from "../story/api";
import { formatDay } from "../story/parts";
import { useStoryCollab } from "./StoryCollab";
import type { PaneContext } from "./SuggestionsPane";

export type Thread = StoryNotes["threads"][number];
/** What a new comment is about. */
export type CommentTarget = { kind: "words"; selection: CanvasSelection } | { kind: "suggestion"; suggestion: SuggestionView };

/** Comments on the draft's words, and on suggestions (docs/collaborative-writing.md#comments). Review feedback is separate. */
export function CommentsPane({ context, threads, pending, failed, resolved, setResolved, target, setTarget, onChange }: { context: PaneContext; threads: Thread[]; pending: boolean; failed: boolean; resolved: boolean; setResolved: (resolved: boolean) => void; target: CommentTarget | null; setTarget: (target: CommentTarget | null) => void; onChange: () => void }) {
  const collab = useStoryCollab()!;
  const endpoint = `/byline/stories/${context.storyId}/notes`;
  const alternative = collab.alternative?.id ?? null;
  // Comments made in an alternative draft belong with it.
  const shown = threads.filter((thread) => (thread.alternative ?? null) === alternative);
  const start = () => {
    const selection = collab.canvas?.selection() ?? null;
    if (selection) setTarget({ kind: "words", selection });
    else toast.info("Select the words your comment is about first.");
  };
  const add = async (text: string, mentions: number[]) => {
    if (!target || !collab.session?.enabled) return;
    const about = target.kind === "words"
      ? { anchor: { generation: collab.session.generation, passage: target.selection.passage, before: target.selection.before, start: target.selection.start, end: target.selection.end } }
      : { suggestion: target.suggestion.id };
    const saved = await postJson<{ id: number; notReached: string[] }>(context.api, endpoint, { text, mentions, ...about, ...(alternative ? { alternative } : {}) });
    warnUnreached(saved.notReached);
    setTarget(null);
    setResolved(false);
    onChange();
    context.setActive({ kind: "comment", id: saved.id });
  };
  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex gap-1">
        <Button type="button" size="xs" variant={resolved ? "ghost" : "secondary"} aria-pressed={!resolved} onClick={() => setResolved(false)}>Open</Button>
        <Button type="button" size="xs" variant={resolved ? "secondary" : "ghost"} aria-pressed={resolved} onClick={() => setResolved(true)}>Resolved</Button>
      </div>
      <Button type="button" size="xs" variant="outline" onMouseDown={(event) => event.preventDefault()} onClick={start} data-new-comment=""><MessageSquarePlus data-icon="inline-start" aria-hidden="true" />Comment on selection</Button>
    </div>
    {target ? <div className="grid gap-2 rounded-md border border-foreground/40 p-3" data-comment-composer="">
      <Quoted text={target.kind === "words" ? target.selection.quote : `Suggestion by ${target.suggestion.author.name}`} />
      <Composer label="Comment" action="Comment" onSend={add} onCancel={() => setTarget(null)} autoFocus />
    </div> : null}
    {failed ? <p role="alert" className="text-sm">Comments could not be loaded. <Button type="button" size="xs" variant="outline" onClick={onChange}>Try again</Button></p> : pending ? <p role="status" className="text-sm text-muted-foreground">Loading comments…</p>
      : !shown.length && !target ? <p className="text-sm text-muted-foreground">{resolved ? "No resolved comments." : "No open comments. Select some words in the article and choose Comment."}</p> : null}
    <ul className="grid gap-2">{shown.map((thread) => <ThreadCard key={thread.id} thread={thread} context={context} path={`${endpoint}/${thread.id}`} onChange={onChange} />)}</ul>
  </div>;
}

function Quoted({ text }: { text: string }) {
  return <p className="flex gap-1.5 text-xs text-muted-foreground"><Quote className="mt-0.5 size-3 shrink-0" aria-hidden="true" /><span className="line-clamp-3 [overflow-wrap:anywhere]">{text}</span></p>;
}

const warnUnreached = (names: readonly string[]) => {
  if (names.length) toast.warning(`${names.join(", ")} can’t open this story, so ${names.length === 1 ? "they weren’t" : "none of them were"} notified. Add them to the story first.`);
};

function Composer({ label, action, onSend, onCancel, autoFocus = false }: { label: string; action: string; onSend: (text: string, mentions: number[]) => Promise<void>; onCancel?: () => void; autoFocus?: boolean }) {
  const [text, setText] = useState("");
  const [mentions, setMentions] = useState<number[]>([]);
  const [mentioning, setMentioning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const people = peopleOptions(useOptionalWorkspace()?.data.people ?? []);
  const send = async () => {
    if (busy || !text.trim()) return;
    setBusy(true); setError("");
    try {
      await onSend(text.trim(), mentions);
      setText(""); setMentions([]); setMentioning(false);
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  };
  return <InlineForm label={label} className="grid gap-2" onSubmit={() => void send()}>
    <Textarea aria-label={label} rows={2} maxLength={4000} value={text} onChange={(event) => setText(event.target.value)} autoFocus={autoFocus} />
    {mentioning ? <PeoplePicker label="Mention" options={people} value={mentions} onChange={setMentions} max={10} hint="They’ll get a notification with a link here." /> : null}
    {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
    <div className="flex flex-wrap gap-1.5">
      <Button type="button" size="xs" disabled={busy || !text.trim()} onClick={() => void send()}>{action}</Button>
      {people.length && !mentioning ? <Button type="button" size="xs" variant="ghost" onClick={() => setMentioning(true)}><AtSign data-icon="inline-start" aria-hidden="true" />Mention</Button> : null}
      {onCancel ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button> : null}
    </div>
  </InlineForm>;
}

function ThreadCard({ thread, context, path, onChange }: { thread: Thread; context: PaneContext; path: string; onChange: () => void }) {
  const current = context.active?.kind === "comment" && context.active.id === thread.id;
  const [replying, setReplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => { if (current) ref.current?.scrollIntoView({ block: "nearest" }); }, [current]);
  const target = { kind: "comment", id: thread.id } as const;
  const lost = thread.anchor !== null && !context.marks.placed(target);
  const about = () => {
    if (thread.suggestion) context.setActive({ kind: "suggestion", id: thread.suggestion });
    else { context.setActive(target); context.marks.reveal(target); }
  };
  const resolve = async () => {
    setBusy(true);
    try {
      await patchJson(context.api, path, { resolved: !thread.resolved, expected: thread.updatedAt });
      toast.success(thread.resolved ? "Comment reopened." : "Comment resolved.");
    } catch (error) { toast.error((error as Error).message); } finally { setBusy(false); onChange(); }
  };
  return <li ref={ref} className="grid gap-2 rounded-md border p-3 data-current:border-foreground/40 data-current:bg-muted/40" data-comment={thread.id} data-current={current ? "" : undefined} data-comment-lost={lost ? "" : undefined}>
    <button type="button" className="grid gap-1 rounded-sm text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50" onClick={about} aria-label={thread.suggestion ? "Show the suggestion this is about" : `Show in the article: ${thread.anchor?.quote.slice(0, 80) ?? ""}`}>
      <Quoted text={thread.anchor?.quote ?? "About a suggestion"} />
    </button>
    {lost ? <Badge variant="outline">These words are no longer in the draft</Badge> : null}
    <Said author={thread.author} via={thread.via} at={thread.createdAt} text={thread.text} context={context} />
    {thread.replies.length ? <ul className="grid gap-2 border-l-2 pl-3" aria-label="Replies">{thread.replies.map((reply, index) => <li key={reply.id ?? index}><Said author={reply.author} via={reply.via} at={reply.at} text={reply.text} context={context} /></li>)}</ul> : null}
    {replying ? <Composer label="Reply" action="Reply" autoFocus onCancel={() => setReplying(false)} onSend={async (text, mentions) => {
      const saved = await patchJson<{ notReached: string[] }>(context.api, path, { text, mentions });
      warnUnreached(saved.notReached);
      setReplying(false);
      onChange();
    }} /> : <div className="flex flex-wrap gap-1.5">
      {thread.resolved ? null : <Button type="button" size="xs" variant="ghost" onClick={() => setReplying(true)}>Reply</Button>}
      {thread.canResolve ? <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => void resolve()}>{thread.resolved ? <RotateCcw data-icon="inline-start" aria-hidden="true" /> : <Check data-icon="inline-start" aria-hidden="true" />}{thread.resolved ? "Reopen" : "Resolve"}</Button> : null}
    </div>}
  </li>;
}

function Said({ author, via, at, text, context }: { author: Thread["author"]; via: Thread["via"]; at: string; text: string; context: PaneContext }) {
  return <div className="grid gap-0.5">
    <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium"><CommentAttribution author={author} via={via} /><span className="truncate">{author.name}</span><time dateTime={at} className="shrink-0 text-xs font-normal text-muted-foreground">{formatDay(at, context.timeZone)}</time></p>
    <p className="text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">{text}</p>
  </div>;
}
