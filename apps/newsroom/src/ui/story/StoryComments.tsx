"use client";

import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { relativeTime } from "@byline/newsroom-screens/home/newsroom-model";
import { workspaceKey } from "@byline/newsroom-screens/story/story-query";
import { articleNotesKey } from "@byline/newsroom-screens/workspace/workspace-query";
import { Bubble, BubbleContent } from "@byline/newsroom-ui/ui/bubble";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@byline/newsroom-ui/ui/collapsible";
import { FieldError } from "@byline/newsroom-ui/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@byline/newsroom-ui/ui/input-group";
import { Message, MessageContent, MessageFooter, MessageHeader } from "@byline/newsroom-ui/ui/message";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { StoryNotes } from "../../newsroom/story-notes";
import { CommentAttribution } from "../activity/CommentAttribution";
import { useStoryCollab } from "../collab/StoryCollab";
import { getJson, patchJson, postJson } from "./api";
import { wordsInContext } from "./comment-context";
import type { StoryScreenContext } from "./StoryScreen";

type Thread = StoryNotes["threads"][number];
const commentsKey = (id: number) => ["byline", "story-notes", id] as const;

function useComments(context: StoryScreenContext, resolved: boolean, page: number, enabled = true) {
  const id = Number(context.storyId);
  return useQuery({
    queryKey: [...commentsKey(id), resolved, page],
    queryFn: () => getJson<StoryNotes>(context.api, `/byline/stories/${id}/notes?resolved=${resolved ? 1 : 0}&page=${page}`),
    refetchInterval: 30_000,
    enabled
  });
}

/** Everything that shows a Story's comments or counts them. */
function useCommentsRefresh(context: StoryScreenContext) {
  const id = Number(context.storyId);
  const cache = useQueryClient();
  return () => {
    void cache.invalidateQueries({ queryKey: commentsKey(id) });
    for (const queries of new Set([cache, context.shellQueries])) {
      void queries.invalidateQueries({ queryKey: workspaceKey(id) });
      void queries.invalidateQueries({ queryKey: articleNotesKey(id) });
    }
  };
}

/** How many comments are open, for the section heading and its jump link. */
export function useOpenCommentCount(context: StoryScreenContext): number {
  return useComments(context, false, 1).data?.summary.openCount ?? 0;
}

/**
 * Every comment on the Story (docs/story-screen.md#plan): questions and
 * discussion among its team. The box to write in is always there, threads
 * show their replies, and a settled one is resolved out of the way. Comments
 * made on the draft in Write are here too, with the words they are about and
 * a way to them (`onWrite` opens Write's comments).
 */
export function StoryComments({ context, onWrite }: { context: StoryScreenContext; onWrite: () => void }) {
  const id = Number(context.storyId);
  const refresh = useCommentsRefresh(context);
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const [showResolved, setShowResolved] = useState(false);
  const query = useComments(context, false, page);
  const resolvedCount = query.data?.summary.resolvedCount ?? 0;
  const add = useMutation({
    mutationFn: () => postJson(context.api, `/byline/stories/${id}/notes`, { text }),
    onSuccess: () => { setText(""); setPage(1); refresh(); }
  });
  return (
    <div className="flex min-w-0 flex-col gap-5" data-story-comments="">
      <CommentBox label="Comment" placeholder="Ask a question or leave a comment…" action="Comment" text={text} onText={setText} busy={add.isPending} error={add.error?.message} onSubmit={() => add.mutate()} />
      <Threads context={context} query={query} page={page} onPage={setPage} empty="No open comments." onWrite={onWrite} />
      {resolvedCount ? (
        <Collapsible open={showResolved} onOpenChange={setShowResolved}>
          <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" className="group/resolved -ml-2 text-muted-foreground" />}><ChevronRight data-icon="inline-start" aria-hidden="true" className="transition-transform group-data-panel-open/resolved:rotate-90" />{resolvedCount} resolved</CollapsibleTrigger>
          <CollapsibleContent className="pt-3"><ResolvedThreads context={context} onWrite={onWrite} /></CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}

function ResolvedThreads({ context, onWrite }: { context: StoryScreenContext; onWrite: () => void }) {
  const [page, setPage] = useState(1);
  return <Threads context={context} query={useComments(context, true, page)} page={page} onPage={setPage} empty="Nothing resolved." onWrite={onWrite} />;
}

function Threads({ context, query, page, onPage, empty, onWrite }: { context: StoryScreenContext; query: ReturnType<typeof useComments>; page: number; onPage: (page: number) => void; empty: string; onWrite: () => void }) {
  if (query.isError && !query.data) return <InlineAlert onAction={() => void query.refetch()}>Comments couldn&apos;t be loaded.</InlineAlert>;
  if (!query.data) return <div role="status" aria-label="Loading comments" className="flex gap-2"><Skeleton className="size-6 rounded-full" /><Skeleton className="h-14 flex-1 rounded-xl" /></div>;
  return (
    <>
      {query.data.threads.length
        ? <ul className="flex min-w-0 flex-col gap-5">{query.data.threads.map((thread) => <li key={thread.id} className="min-w-0"><CommentThread context={context} thread={thread} onWrite={onWrite} /></li>)}</ul>
        : <p className="text-sm text-muted-foreground">{empty}</p>}
      {page > 1 || query.data.hasNextPage ? <div className="mt-3 flex gap-2">
        <Button type="button" size="sm" variant="outline" disabled={page === 1} onClick={() => onPage(page - 1)}>Newer</Button>
        <Button type="button" size="sm" variant="outline" disabled={!query.data.hasNextPage} onClick={() => onPage(page + 1)}>Older</Button>
      </div> : null}
    </>
  );
}

function CommentThread({ context, thread, onWrite }: { context: StoryScreenContext; thread: Thread; onWrite: () => void }) {
  const path = `/byline/stories/${Number(context.storyId)}/notes/${thread.id}`;
  const refresh = useCommentsRefresh(context);
  const collab = useStoryCollab();
  const [replying, setReplying] = useState(false);
  const [text, setText] = useState("");
  const reply = useMutation({
    mutationFn: () => patchJson(context.api, path, { text }),
    onSuccess: () => { setText(""); setReplying(false); refresh(); }
  });
  const resolve = useMutation({
    mutationFn: () => patchJson(context.api, path, { resolved: !thread.resolved, expected: thread.updatedAt }),
    onSuccess: () => toast.success(thread.resolved ? "Comment reopened." : "Comment resolved."),
    onError: (error: Error) => toast.error(error.message),
    onSettled: refresh
  });
  // Where the draft can be opened with its comments beside it (the Story is written together).
  const onDraft = Boolean(thread.anchor || thread.suggestion || thread.alternative);
  const show = onDraft && collab?.session?.enabled ? () => { void collab.showComment(thread).then(onWrite, (error: Error) => toast.error(error.message)); } : null;
  // Nudged so the labels line up with the words in the bubble above.
  const actions = thread.resolved && !thread.canResolve && !show ? null : (
    <div className="ml-1 flex flex-wrap gap-x-1">
      {thread.resolved ? null : <Button type="button" size="xs" variant="ghost" className="touch-hit text-muted-foreground" onClick={() => setReplying(true)}>Reply</Button>}
      {thread.canResolve ? <Button type="button" size="xs" variant="ghost" className="touch-hit text-muted-foreground" disabled={resolve.isPending} onClick={() => resolve.mutate()}>{thread.resolved ? "Reopen" : "Resolve"}</Button> : null}
      {show ? <Button type="button" size="xs" variant="ghost" className="touch-hit text-muted-foreground" onClick={show}>Show in Write</Button> : null}
    </div>
  );
  return (
    <article className="flex min-w-0 flex-col gap-2" aria-label={`Comment from ${thread.author.name}`} data-comment={thread.id}>
      <Comment context={context} author={thread.author} via={thread.via} at={thread.createdAt} text={thread.text} about={onDraft ? <About thread={thread} /> : null}>
        {thread.replies.length || replying ? null : actions}
      </Comment>
      {thread.replies.length ? <ul className="flex min-w-0 flex-col gap-2 pl-8">{thread.replies.map((entry, index) => (
        <li key={entry.id ?? index} className="min-w-0"><Comment context={context} author={entry.author} via={entry.via} at={entry.at} text={entry.text} /></li>
      ))}</ul> : null}
      {thread.replies.length && !replying ? <div className="pl-8">{actions}</div> : null}
      {replying ? <div className="pl-8"><CommentBox label="Reply" placeholder={`Reply to ${thread.author.name}…`} action="Reply" autoFocus text={text} onText={setText} busy={reply.isPending} error={reply.error?.message} onSubmit={() => reply.mutate()} onCancel={() => { setReplying(false); setText(""); reply.reset(); }} /></div> : null}
    </article>
  );
}

/** What a comment made in Write is about: its words in their sentence, or a suggested change. Quoted at the top of its bubble. */
function About({ thread }: { thread: Thread }) {
  const context = thread.anchor ? wordsInContext(thread.anchor) : null;
  return (
    <div className="mb-1.5 border-l-2 border-foreground/20 pl-2 text-xs leading-normal whitespace-normal text-muted-foreground" data-comment-about="">
      {context
        ? <blockquote className="m-0 line-clamp-4"><span className="sr-only">On the words: </span>{context.lead}<mark className="rounded-xs bg-amber-200/70 text-foreground dark:bg-amber-400/25">{context.words}</mark>{context.tail}</blockquote>
        : thread.suggestion ? <p className="m-0">About a suggested change</p> : null}
      {thread.alternative ? <p className="m-0">In an alternative draft</p> : null}
    </div>
  );
}

function Comment({ context, author, via, at, text, about, children }: { context: StoryScreenContext; author: Thread["author"]; via: Thread["via"]; at: string; text: string; about?: ReactNode; children?: ReactNode }) {
  return (
    <Message>
      <span className="shrink-0 pt-0.5"><CommentAttribution author={author} via={via} /></span>
      <MessageContent className="gap-1">
        <MessageHeader className="gap-1.5 px-0"><span className="truncate text-foreground">{author.name}</span><time dateTime={at} title={new Date(at).toLocaleString("en-US", { timeZone: context.timeZone })} className="shrink-0 font-normal">{relativeTime(at, context.timeZone)}</time></MessageHeader>
        <Bubble variant="muted" className="max-w-full"><BubbleContent className="whitespace-pre-wrap [overflow-wrap:anywhere]">{about}{text}</BubbleContent></Bubble>
        {children ? <MessageFooter className="px-0">{children}</MessageFooter> : null}
      </MessageContent>
    </Message>
  );
}

/** One text box for a new comment or a reply. ⌘/Ctrl+Enter sends; its button shows once there is something to send. */
function CommentBox({ label, placeholder, action, text, onText, busy, error, onSubmit, onCancel, autoFocus = false }: { label: string; placeholder: string; action: string; text: string; onText: (text: string) => void; busy: boolean; error?: string; onSubmit: () => void; onCancel?: () => void; autoFocus?: boolean }) {
  const ready = Boolean(text.trim()) && !busy;
  const submit = () => { if (ready) onSubmit(); };
  return (
    <InlineForm label={label} className="flex min-w-0 flex-col gap-1" onSubmit={submit} onCancel={onCancel}>
      <InputGroup>
        <InputGroupTextarea aria-label={label} placeholder={placeholder} rows={text ? 3 : 1} maxLength={4000} autoFocus={autoFocus} disabled={busy} value={text} onChange={(event) => onText(event.target.value)} />
        {text.trim() || onCancel ? (
          <InputGroupAddon align="block-end" className="justify-end gap-1">
            {onCancel ? <InputGroupButton type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Cancel</InputGroupButton> : null}
            <InputGroupButton type="button" size="sm" variant="default" disabled={!ready} onClick={submit}>{busy ? <Spinner data-icon="inline-start" /> : null}{action}</InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      {error ? <FieldError>{error}</FieldError> : null}
    </InlineForm>
  );
}
