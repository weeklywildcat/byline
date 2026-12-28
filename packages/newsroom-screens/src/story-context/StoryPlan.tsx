import { useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { PeopleAvatars } from "@byline/newsroom-ui/components/people-avatars";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { exactDate } from "../home/newsroom-model";
import { PlanningProperties, StackedProperty } from "../workspace/DetailsSection";
import { BRIEF_MAX } from "../workspace/reporting-model";
import { applyBrief } from "../workspace/workspace-cache";
import { useWorkspace, useWorkspaceCache } from "../workspace/workspace-context";
import { workspaceError, type WorkspaceError } from "../workspace/workspace-errors";
import { names, sectionNames } from "../workspace/workspace-model";
import type { StoryWorkspace } from "../workspace/workspace-types";
import { storyTodos } from "./todo-model";

/**
 * Plan's brief (docs/story-screen.md#plan), built from the existing Story
 * Workspace records: what the Story is, in words, then one strip of facts
 * (who, by when, where it runs). The to-do list is `StoryTodo.tsx`.
 */

/** People working on the Story besides its writers: whoever has its media, tasks or interviews. */
export function otherContributors(data: Pick<StoryWorkspace, "story" | "contributors" | "mediaAssignments" | "tasks" | "appointments">): string[] {
  const writers = new Set((data.contributors.contributors.length ? data.contributors.contributors : data.story.authors).map((person) => Number(person.id)));
  if (data.story.editor) writers.add(data.story.editor.id);
  const others = new Map<number, string>();
  const add = (person: { id: number | string; name: string } | null | undefined) => {
    if (!person || !person.name) return;
    const id = Number(person.id);
    if (!writers.has(id) && !others.has(id)) others.set(id, person.name);
  };
  for (const assignment of data.mediaAssignments) add(assignment.assignee);
  for (const task of data.tasks) if (task.state !== "completed") add(task.assignee as { id: number; name: string } | null);
  for (const appointment of data.appointments) for (const person of appointment.assignees) add(person);
  return [...others.values()];
}

export type StoryBriefProps = {
  /** Host-owned fields, when the host has the Story's article form available. */
  writersControl?: ReactNode;
  sectionControl?: ReactNode;
};

export function StoryBrief({ writersControl, sectionControl }: StoryBriefProps) {
  const { data, timezone } = useWorkspace();
  const writers = data.contributors.contributors.length ? data.contributors.contributors : data.story.authors;
  const others = useMemo(() => otherContributors(data), [data]);
  const { isScheduled, scheduledAt } = data.story.publicationState;
  return (
    <div className="flex min-w-0 flex-col gap-5" data-story-brief="">
      <BriefText />
      <div role="group" aria-label="Story details" className="grid grid-cols-2 gap-x-6 gap-y-3 border-t pt-4 @min-[520px]/plan-card:grid-cols-3" data-story-brief-facts="">
        <StackedProperty label={writers.length === 1 ? "Reporter" : "Reporters"}>
          {writersControl ?? (writers.length ? <span className="flex min-w-0 items-center gap-2"><PeopleAvatars people={writers} tooltips={false} /><span className="min-w-0">{names(writers)}</span></span> : <span className="text-muted-foreground">No one yet</span>)}
        </StackedProperty>
        <PlanningProperties layout="stacked" />
        <StackedProperty label="Section">{sectionControl ?? (sectionNames(data.sections) || <span className="text-muted-foreground">None</span>)}</StackedProperty>
        {others.length ? <StackedProperty label="Also working on it">{others.join(", ")}</StackedProperty> : null}
        {isScheduled && scheduledAt ? <StackedProperty label="Scheduled">{exactDate(scheduledAt, timezone)}</StackedProperty> : null}
      </div>
    </div>
  );
}

const PROMPT = "What is this story about? The question it answers, who to talk to, what you still need to find out.";

/** The brief itself: the plan's private text, edited in place, with a conflict check against what the reader last saw. */
function BriefText() {
  const { storyId, client, data, caps, reload, announce, sectionError } = useWorkspace();
  const cache = useWorkspaceCache();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<WorkspaceError | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const failed = sectionError("brief");
  const refocus = () => requestAnimationFrame(() => trigger.current?.focus());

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
      announce("Brief saved.");
      refocus();
    },
    onError: (failure, _text, context) => {
      cache.write((current) => applyBrief(current, context?.previous ?? ""));
      setError(workspaceError(failure, "The brief couldn't be saved. Try again."));
    },
    onSettled: () => { void cache.invalidate(); }
  });

  const start = () => { setDraft(data.brief); setError(null); setEditing(true); };
  const cancel = () => { if (save.isPending) return; setEditing(false); setError(null); refocus(); };
  const submit = () => { if (draft !== data.brief && !save.isPending) save.mutate({ text: draft, expected: data.brief }); };

  if (failed) return <InlineAlert onAction={() => void reload()}>The brief couldn't be loaded.</InlineAlert>;
  if (editing) return (
    <InlineForm label="Edit brief" className="flex flex-col gap-2" onSubmit={submit} onCancel={cancel}>
      <Textarea value={draft} aria-label="Story brief" maxLength={BRIEF_MAX} rows={6} autoFocus disabled={save.isPending} placeholder={PROMPT} className="text-base/relaxed md:text-base/relaxed" onChange={(event) => setDraft(event.target.value)} />
      {error ? <InlineAlert onAction={error.conflict ? () => void reload().then(() => setDraft(cache.read()?.brief ?? "")) : undefined} actionLabel="Reload latest">{error.message}</InlineAlert> : null}
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-xs text-muted-foreground">Only the newsroom sees this.</p>
        <Button type="button" variant="ghost" size="sm" onClick={cancel} disabled={save.isPending}>Cancel</Button>
        <Button type="button" size="sm" disabled={save.isPending || draft === data.brief} onClick={submit}>{save.isPending ? <Spinner data-icon="inline-start" /> : null}Save</Button>
      </div>
    </InlineForm>
  );
  if (!data.brief) return caps.editBrief
    ? <button ref={trigger} type="button" className="w-full rounded-lg border border-dashed p-4 text-left text-sm text-muted-foreground outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50" onClick={start}><span className="block font-medium text-foreground">Write the brief</span>{PROMPT}</button>
    : <p className="text-sm text-muted-foreground">No brief yet.</p>;
  return (
    <div className="flex items-start justify-between gap-3">
      <p className="max-w-prose min-w-0 text-base/relaxed whitespace-pre-wrap [overflow-wrap:anywhere]" data-story-brief-text="">{data.brief}</p>
      {caps.editBrief ? <Button ref={trigger} type="button" variant="ghost" size="sm" className="-mt-0.5 -mr-2 shrink-0 text-muted-foreground" onClick={start} aria-label="Edit brief"><Pencil data-icon="inline-start" aria-hidden="true" />Edit</Button> : null}
    </div>
  );
}

/** How much is still open on the Story, for the To-do heading. */
export function useOpenWorkCount(): number {
  const { data, timezone, now } = useWorkspace();
  return storyTodos(data, timezone, now).open.length;
}
