import { useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Check, ChevronRight, Circle, Pencil, Plus } from "lucide-react";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { AspectRatio } from "@byline/newsroom-ui/ui/aspect-ratio";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@byline/newsroom-ui/ui/collapsible";
import { Field, FieldDescription, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { setTaskCompletionState, type EditorialTask } from "../editorial/editorial-model";
import { MediaDialog } from "../workspace/MediaDialog";
import { TaskDialog } from "../workspace/TasksSection";
import { useDialogTarget } from "../workspace/dialog-target";
import { BRIEF_MAX, MEDIA_STATUS_LABELS, labelFor } from "../workspace/reporting-model";
import { applyBrief, applyMedia, applyTask } from "../workspace/workspace-cache";
import { useWorkspace, useWorkspaceCache } from "../workspace/workspace-context";
import { workspaceError, type WorkspaceError } from "../workspace/workspace-errors";
import { completedTasks, dueText, isOverdue, openTasks } from "../workspace/workspace-model";
import type { StoryMediaAssignment } from "../workspace/workspace-types";

/** A quiet titled group: a small uppercase heading, an optional action, then content. Never a Card. */
export function ContextSection({ id, title, action, children, level = 2 }: { id: string; title: string; action?: ReactNode; children: ReactNode; level?: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2";
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2" data-context-section={id}>
      <div className="flex min-h-7 items-center justify-between gap-2">
        <Heading id={id} className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</Heading>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------- Angle */

/**
 * What this Story is trying to tell readers. Stored as the plan's brief (the
 * same text and the same conflict check); only the name changed.
 *
 * Plan's Story Brief shows the same text larger, as the assignment
 * (`prominent`), with its own title and prompt.
 */
export type AngleProps = { title?: string; prompt?: string; prominent?: boolean; level?: 2 | 3; id?: string };

export function Angle({ title = "Angle", prompt = "What is this story trying to tell readers?", prominent = false, level = 2, id = "context-angle" }: AngleProps = {}) {
  const { storyId, client, data, caps, reload, announce, sectionError } = useWorkspace();
  const cache = useWorkspaceCache();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<WorkspaceError | null>(null);
  const edit = useRef<HTMLButtonElement | null>(null);
  const failed = sectionError("brief");
  const canEdit = caps.editBrief && !failed;

  const save = useMutation({
    mutationFn: ({ text, expected }: { text: string; expected: string }) => client.saveBrief(storyId, text, expected),
    onMutate: async ({ text }) => {
      setError(null);
      await cache.cancel();
      const previous = cache.read()?.brief ?? "";
      cache.write((current) => applyBrief(current, text));
      return { previous };
    },
    onSuccess: (response) => {
      cache.write((current) => applyBrief(current, response.brief));
      setEditing(false);
      announce("Angle saved.");
      requestAnimationFrame(() => edit.current?.focus());
    },
    onError: (failure, _text, context) => {
      cache.write((current) => applyBrief(current, context?.previous ?? ""));
      setError(workspaceError(failure, "The angle couldn't be saved. Try again."));
    },
    onSettled: () => { void cache.invalidate(); }
  });

  const start = () => { setDraft(data.brief); setError(null); setEditing(true); };
  const cancel = () => { setEditing(false); setError(null); requestAnimationFrame(() => edit.current?.focus()); };

  return (
    <ContextSection id={id} title={title} level={level} action={canEdit && !editing ? <Button ref={edit} type="button" variant="ghost" size="xs" onClick={start} aria-label={`${data.brief ? "Edit" : "Add"} ${title.toLowerCase()}`}><Pencil data-icon="inline-start" aria-hidden="true" />{data.brief ? "Edit" : "Add"}</Button> : null}>
      {failed ? <InlineAlert onAction={() => void reload()}>The angle couldn't be loaded.</InlineAlert> : editing ? (
        // Not a native <form>: this sits inside Payload's document form, where a nested submit reloads the page.
        <div role="group" aria-label={`Edit ${title.toLowerCase()}`} className="flex flex-col gap-2">
          <Field>
            <FieldLabel htmlFor={`${id}-input`} className="sr-only">{title}</FieldLabel>
            <Textarea id={`${id}-input`} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={BRIEF_MAX} rows={prominent ? 7 : 4} autoFocus disabled={save.isPending} placeholder={prompt} onKeyDown={(event) => { if (event.key === "Escape") cancel(); if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && draft !== data.brief && !save.isPending) { event.preventDefault(); save.mutate({ text: draft, expected: data.brief }); } }} />
            <FieldDescription>Private to the newsroom. Never article copy.</FieldDescription>
          </Field>
          {error ? <InlineAlert onAction={error.conflict ? () => void reload().then(() => setDraft(cache.read()?.brief ?? "")) : undefined} actionLabel="Reload latest">{error.message}</InlineAlert> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={save.isPending}>Cancel</Button>
            <Button type="button" size="sm" disabled={save.isPending || draft === data.brief} onClick={() => save.mutate({ text: draft, expected: data.brief })}>{save.isPending ? <Spinner data-icon="inline-start" /> : null}Save</Button>
          </div>
        </div>
      ) : data.brief
        ? <p className={prominent ? "max-w-prose text-base/relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" : "text-sm/relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"} data-story-brief-text="">{data.brief}</p>
        : <p className="text-sm text-muted-foreground">{canEdit ? prompt : `No ${title.toLowerCase()} yet.`}</p>}
    </ContextSection>
  );
}

/* ------------------------------------------------------------------- Media */

function mediaDone(assignment: StoryMediaAssignment): boolean {
  return assignment.status === "done" || assignment.status === "selected";
}

export function MediaContext({ leadImage, title = "Media", level = 2, id = "context-media" }: { leadImage: { url: string | null; alt: string | null } | null; title?: string; level?: 2 | 3; id?: string }) {
  const { storyId, client, data, timezone, now, caps, currentUserId, announce } = useWorkspace();
  const cache = useWorkspaceCache();
  const dialog = useDialogTarget<StoryMediaAssignment>("[data-context-add=media]");
  const complete = useMutation({
    mutationFn: ({ assignment, status }: { assignment: StoryMediaAssignment; status: "done" | "in-progress" }) => client.saveMediaAssignment(storyId, { status, expectedUpdatedAt: assignment.updatedAt }, assignment.id),
    onMutate: async ({ assignment, status }) => {
      await cache.cancel();
      const previous = cache.read();
      cache.write((current) => current ? { ...current, mediaAssignments: current.mediaAssignments.map((item) => item.id === assignment.id ? { ...item, status } : item) } : current);
      return { previous };
    },
    onSuccess: (response, { assignment, status }) => {
      cache.write((current) => applyMedia(current, response));
      const message = status === "done" ? `Marked ${assignment.title} done.` : `Reopened ${assignment.title}.`;
      announce(message);
      toast.success(message, {
        action: {
          label: "Undo",
          onClick: () => {
            void client.saveMediaAssignment(storyId, { status: assignment.status }, assignment.id).then((restored) => {
              cache.write((current) => applyMedia(current, restored));
              announce(`Restored ${assignment.title}.`);
              void cache.invalidate();
            }).catch((failure) => toast.error(workspaceError(failure, "The media status change couldn’t be undone.").message));
          }
        }
      });
    },
    onError: (failure, _variables, context) => {
      if (context?.previous) cache.write(() => context.previous);
      const message = workspaceError(failure, "The media status couldn’t be saved. Try again.").message;
      announce(message);
      toast.error(message);
    },
    onSettled: () => { void cache.invalidate(); }
  });
  const assignments = [...data.mediaAssignments].sort((a, b) => a.order - b.order);
  return (
    <ContextSection id={id} title={title} level={level}>
      {leadImage?.url ? (
        <div className="flex items-center gap-3">
          <div className="w-16 shrink-0 overflow-hidden rounded-md bg-muted"><AspectRatio ratio={3 / 2}><img src={leadImage.url} alt={leadImage.alt ?? ""} className="size-full object-cover" /></AspectRatio></div>
          <p className="flex items-center gap-1.5 text-sm"><Check className="size-4 text-muted-foreground" aria-hidden="true" />Lead image selected</p>
        </div>
      ) : null}
      {assignments.length ? (
        <ItemGroup className="gap-0" aria-label="Media work">
          {assignments.map((assignment) => {
            const done = mediaDone(assignment);
            const due = done ? "" : dueText(assignment.dueAt, timezone, now);
            return (
              <Item key={assignment.id} size="xs" className="px-0" data-plan-media-assignment={assignment.id}>
                <ItemMedia>
                  {caps.manageMedia || assignment.assigneeId === currentUserId
                    ? <Checkbox aria-label={done ? `Reopen ${assignment.title}` : `Mark ${assignment.title} done`} checked={done} disabled={complete.isPending && complete.variables?.assignment.id === assignment.id} onCheckedChange={(checked) => complete.mutate({ assignment, status: checked ? "done" : "in-progress" })} />
                    : done ? <Check aria-label="Done" className="size-4 text-muted-foreground" /> : <Circle aria-label="Open" className="size-4 text-muted-foreground" />}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle><button type="button" className={done ? "touch-hit text-left font-normal text-muted-foreground line-through hover:underline" : "touch-hit text-left font-normal hover:underline"} onClick={(event) => dialog.openWith(assignment, event.currentTarget)}>{assignment.title}</button></ItemTitle>
                  <ItemDescription>
                    {[assignment.assignee?.name ?? "No one assigned", done ? labelFor(MEDIA_STATUS_LABELS, assignment.status) : due].filter(Boolean).join(" · ")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {!done && isOverdue(assignment.dueAt, timezone, now) ? <span className="text-xs text-warning">Late</span> : null}
                  <Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit media assignment: ${assignment.title}`} onClick={(event) => dialog.openWith(assignment, event.currentTarget)}><Pencil /></Button>
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      ) : null}
      {!assignments.length && !leadImage?.url ? <p className="text-sm text-muted-foreground">No photos, video or graphics assigned.</p> : null}
      {caps.manageMedia ? <Button type="button" variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground" data-context-add="media" onClick={(event) => dialog.openWith(null, event.currentTarget)}><Plus data-icon="inline-start" aria-hidden="true" />Add media assignment</Button> : null}
      <MediaDialog key={`media-${dialog.session}`} open={dialog.open} assignment={dialog.target} onClose={dialog.close} finalFocus={dialog.finalFocus} />
    </ContextSection>
  );
}

/* --------------------------------------------------------------- Checklist */

/**
 * Small things that don't belong anywhere better: confirm a number, check a
 * spelling. (Interviews are sources and appointments, photos are media,
 * writing is the Story, editing is review.) Stored as the Story's tasks.
 */
export function Checklist({ title = "Checklist", addLabel = "Add checklist item", level = 2, id = "context-checklist" }: { title?: string; addLabel?: string; level?: 2 | 3; id?: string }) {
  const { editorial, data, timezone, now, caps, announce } = useWorkspace();
  const cache = useWorkspaceCache();
  const dialog = useDialogTarget<EditorialTask>("[data-context-add=checklist]");
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const open = openTasks(data.tasks);
  const done = completedTasks(data.tasks);
  const toggle = useMutation({
    mutationFn: ({ task, state }: { task: EditorialTask; state: "open" | "completed" }) => editorial.updateTask(task.id, { state }),
    onMutate: async ({ task, state }) => {
      setBusy((current) => new Set(current).add(String(task.id)));
      await cache.cancel();
      cache.write((current) => applyTask(current, setTaskCompletionState(task, state)));
    },
    onSuccess: (updated, { task, state }) => {
      cache.write((current) => applyTask(current, updated));
      announce(state === "completed" ? `Checked off ${task.title}.` : `Unchecked ${task.title}.`);
    },
    onError: (failure, { task }) => {
      cache.write((current) => applyTask(current, task));
      toast.error(workspaceError(failure, "That couldn't be saved. Try again.").message);
    },
    onSettled: (_result, _error, { task }) => {
      setBusy((current) => { const next = new Set(current); next.delete(String(task.id)); return next; });
      void cache.invalidate();
    }
  });

  const row = (task: EditorialTask) => {
    const complete = task.state === "completed";
    const due = complete ? "" : dueText(task.dueAt, timezone, now);
    const id = `context-check-${task.id}`;
    return (
      <Item key={task.id} size="xs" className="px-0">
        <ItemMedia><Checkbox id={id} checked={complete} aria-disabled={busy.has(String(task.id)) || undefined} onCheckedChange={(checked) => { if (!busy.has(String(task.id))) toggle.mutate({ task, state: checked ? "completed" : "open" }); }} /></ItemMedia>
        <ItemContent>
          <ItemTitle className="font-normal"><label htmlFor={id} className={complete ? "text-muted-foreground line-through" : undefined}>{task.title}</label></ItemTitle>
          {due || task.assignee ? <ItemDescription className={isOverdue(task.dueAt, timezone, now) && !complete ? "text-warning" : undefined}>{[due, task.assignee?.name].filter(Boolean).join(" · ")}</ItemDescription> : null}
        </ItemContent>
        {caps.addTask ? <ItemActions><Button type="button" variant="ghost" size="icon-xs" aria-label={`Edit ${task.title}`} onClick={(event) => dialog.openWith(task, event.currentTarget)}><Pencil aria-hidden="true" /></Button></ItemActions> : null}
      </Item>
    );
  };

  return (
    <ContextSection id={id} title={title} level={level}>
      {open.length ? <ItemGroup className="gap-0" aria-label={`${title}: open`}>{open.map(row)}</ItemGroup> : <p className="text-sm text-muted-foreground">{done.length ? "All done." : "Nothing on the checklist."}</p>}
      {done.length ? (
        <Collapsible>
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
            <ChevronRight data-icon="inline-start" aria-hidden="true" className="transition-transform in-data-panel-open:rotate-90" />{done.length} completed
          </CollapsibleTrigger>
          <CollapsibleContent><ItemGroup className="gap-0" aria-label="Completed">{done.map(row)}</ItemGroup></CollapsibleContent>
        </Collapsible>
      ) : null}
      {/* A labelled add, like Add media assignment: an icon-only "+" beside the heading was easy to miss and unclear. */}
      {caps.addTask ? <Button type="button" variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground" data-context-add="checklist" onClick={(event) => dialog.openWith(null, event.currentTarget)}><Plus data-icon="inline-start" aria-hidden="true" />{addLabel}</Button> : null}
      <TaskDialog key={`task-${dialog.session}`} open={dialog.open} task={dialog.target} wording="checklist" onClose={dialog.close} finalFocus={dialog.finalFocus} />
    </ContextSection>
  );
}
