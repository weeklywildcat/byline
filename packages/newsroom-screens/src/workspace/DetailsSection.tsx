
import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { describeEditorialError, type ContributorEntry } from "../editorial/editorial-model";
import { checkVideoUrl, normalizeStoryVideoSettings, STORY_FORMAT_OPTIONS, videoDurationLabel, videoStoryProblem, type StoryFormat } from "../editorial/story-video-model";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { PeopleAvatars } from "@byline/newsroom-ui/components/people-avatars";
import { AssigneePicker, DatePicker, WritersPicker, valueSelectTriggerClass } from "../editorial/pickers";
import { useWorkloadHints } from "../editorial/workload-hints";
import { Card, CardContent, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { Field, FieldContent, FieldGroup, FieldTitle } from "@byline/newsroom-ui/ui/field";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@byline/newsroom-ui/ui/toggle-group";
import { dateLabel, exactDate } from "../home/newsroom-model";
import { SectionFailed } from "./parts";
import { applyFormat, applyWorkflowPayload, patchStory, type StoryPatch } from "./workspace-cache";
import { useWorkspace, useWorkspaceCache } from "./workspace-context";
import { workspaceError } from "./workspace-errors";
import { names, peopleOptions, sectionNames } from "./workspace-model";
import type { WorkspaceStatus } from "./workspace-types";

type Changes = { status?: string; editorId?: number | null; deadline?: string | null; plannedPublishAt?: string | null };

/** Saves the story's editor, deadline, publication target or stage, with the optimistic update and the conflict handling every host shares. */
function usePlanningUpdate() {
  const { storyId, editorial, data, announce } = useWorkspace();
  const cache = useWorkspaceCache();
  const update = useMutation({
    mutationFn: ({ changes, revision }: { changes: Changes; revision: number }) => editorial.updateWorkflow(storyId, { ...changes, expectedRevision: revision }),
    onMutate: async ({ changes }) => {
      await cache.cancel();
      const current = cache.read();
      const previous: StoryPatch = current ? { workflow: current.story.workflow, deadline: current.story.deadline, plannedPublication: current.story.plannedPublication, editor: current.story.editor } : {};
      const patch: StoryPatch = {};
      if (changes.status) { const status = current?.statuses.find((candidate) => candidate.id === changes.status); if (status) patch.workflow = status as WorkspaceStatus as never; }
      if (changes.deadline !== undefined) patch.deadline = changes.deadline;
      if (changes.plannedPublishAt !== undefined) patch.plannedPublication = changes.plannedPublishAt;
      if (changes.editorId !== undefined) { const person = current?.people.find((candidate) => Number(candidate.id) === changes.editorId); patch.editor = person ? { id: Number(person.id), name: person.name } : null; }
      cache.write((data) => patchStory(data, patch));
      return { previous, revision: current?.revision };
    },
    onSuccess: (payload) => { cache.write((current) => applyWorkflowPayload(current, payload)); announce("Story details saved."); },
    onError: (error, _vars, context) => {
      if (context) cache.write((current) => { const reverted = patchStory(current, context.previous); return reverted && context.revision !== undefined ? { ...reverted, revision: context.revision } : reverted; });
      const failure = workspaceError(error, "The story couldn't be updated. Try again.");
      toast.error(failure.message);
      announce(failure.message);
    },
    onSettled: () => { void cache.invalidate(); }
  });
  const save = (changes: Changes) => update.mutate({ changes, revision: data.revision });
  return { save, update };
}

/**
 * The story's facts as a compact definition list, not a settings form. A
 * deadline, a planned publication date and a WordPress schedule are three
 * different things, and are labelled so.
 */
export function DetailsSection() {
  const { storyId, client, editorial, data, timezone, now, caps, reload, announce, sectionError, articleInForm } = useWorkspace();
  const cache = useWorkspaceCache();
  const { story } = data;
  const contributorsFailed = sectionError("contributors");
  const people = peopleOptions(data.people);
  const hints = useWorkloadHints(client.getWorkloadHints, caps.assign);
  const statuses = data.statuses.filter((status) => status.selectable);
  const wpState = story.publicationState;
  const scheduled = wpState.isScheduled && wpState.scheduledAt ? ` · ${exactDate(wpState.scheduledAt, timezone)}` : wpState.isPublished && wpState.publishedAt ? ` · ${exactDate(wpState.publishedAt, timezone)}` : "";
  const overdue = Boolean(story.deadline) && !wpState.isPublished && dateLabel(story.deadline, timezone, now).endsWith("overdue");

  const { save, update } = usePlanningUpdate();

  const writers = useMutation({
    mutationFn: (value: ContributorEntry[]) => editorial.saveContributors(storyId, value),
    onSuccess: (payload) => { cache.write((current) => current ? { ...current, contributors: { ...payload, contributors: payload.contributors.map((person) => ({ ...person, kind: person.kind ?? "user" })), available: (payload.available ?? current.contributors.available ?? []).map((person) => ({ ...person, kind: person.kind ?? "user" })) } } : current); announce("Writers saved."); },
    onError: (error) => { const message = describeEditorialError(error, "Writers couldn't be saved. Try again."); toast.error(message); announce(message); },
    onSettled: () => { void cache.invalidate(); }
  });

  const editor = story.editor ? people.find((person) => Number(person.id) === story.editor!.id) ?? { id: story.editor.id, kind: "user" as const, name: story.editor.name } : null;
  const busy = update.isPending;

  const shownWriters = data.contributors.contributors.length ? data.contributors.contributors : story.authors;
  return <Card size="sm" role="region" aria-labelledby="ws-details-title" id="ws-details" className="order-2 lg:order-none">
    <CardHeader><CardTitle id="ws-details-title" role="heading" aria-level={2}>Details</CardTitle></CardHeader>
    <CardContent>
      <FieldGroup className="gap-2">
        <Property label="Workflow">
          {caps.changeStatus ? <Select items={data.statuses.map((status) => ({ value: status.id, label: status.label }))} value={story.workflow.id} disabled={busy} onValueChange={(id) => { if (id && id !== story.workflow.id) save({ status: id }); }}>
            <SelectTrigger aria-label="Workflow" className={valueSelectTriggerClass}><SelectValue /></SelectTrigger>
            <SelectContent>{statuses.map((status) => <SelectItem key={status.id} value={status.id}>{status.label}</SelectItem>)}</SelectContent>
          </Select> : story.workflow.label}
        </Property>
        <Property label="Writers">
          {contributorsFailed ? <SectionFailed what="writers" onRetry={() => void reload()} /> : data.contributors.canEdit && !articleInForm ? <WritersPicker people={data.contributors.available || []} value={data.contributors.contributors} onChange={(value) => writers.mutate(value)} disabled={writers.isPending} hints={hints} /> : shownWriters.length ? <span className="flex items-center gap-2"><PeopleAvatars people={shownWriters} tooltips={false} />{names(shownWriters)}</span> : "None"}
        </Property>
        <Property label="Editor">
          {caps.assign ? <AssigneePicker appearance="value" label="Editor" placeholder="No editor" people={people} value={editor} onChange={(person) => save({ editorId: person ? Number(person.id) : null })} disabled={busy} hints={hints} /> : story.editor?.name || "None"}
        </Property>
        <Property label="Story deadline">
          {caps.assign ? <DatePicker appearance="value" label="Story deadline" dateOnly value={story.deadline} timezone={timezone} disabled={busy} onChange={(deadline) => save({ deadline })} /> : <>{exactDate(story.deadline, timezone)}</>}
          {overdue ? <span className="ml-2 text-xs text-warning">Overdue</span> : null}
        </Property>
        <Property label="Publication target">
          {caps.assign ? <DatePicker appearance="value" label="Publication target" value={story.plannedPublication} timezone={timezone} disabled={busy} onChange={(plannedPublishAt) => save({ plannedPublishAt })} /> : <>{exactDate(story.plannedPublication, timezone)}</>}
        </Property>
        <Property label="Publication">{wpState.label}{scheduled}</Property>
        <Property label="Section">{sectionNames(data.sections) || "None"}</Property>
        {/* With the article in a form on the same screen, format and video are edited there, never here. */}
        {articleInForm ? null : <FormatProperties />}
      </FieldGroup>
      {update.isError && update.error && workspaceError(update.error).conflict ? <InlineAlert className="mt-3" onAction={() => void reload()} actionLabel="Reload">{workspaceError(update.error).message}</InlineAlert> : null}
    </CardContent>
  </Card>;
}

/**
 * The editor, deadline and publication target as editable rows (editors only; everyone else reads them).
 * The Story screen's details panel uses these in place of the old Plan tab's Details card.
 */
export function PlanningProperties({ layout = "rows" }: { /** `stacked`: label over value, laid out by the caller's own grid. */ layout?: "rows" | "stacked" } = {}) {
  const { data, timezone, now, caps, reload, client } = useWorkspace();
  const { story } = data;
  const people = peopleOptions(data.people);
  const hints = useWorkloadHints(client.getWorkloadHints, caps.assign);
  const { save, update } = usePlanningUpdate();
  const busy = update.isPending;
  const overdue = Boolean(story.deadline) && !story.publicationState.isPublished && dateLabel(story.deadline, timezone, now).endsWith("overdue");
  const editor = story.editor ? people.find((person) => Number(person.id) === story.editor!.id) ?? { id: story.editor.id, kind: "user" as const, name: story.editor.name } : null;
  const Fact = layout === "stacked" ? StackedProperty : Property;
  const facts = <>
      <Fact label="Editor">
        {caps.assign ? <AssigneePicker appearance="value" label="Editor" placeholder="No editor" people={people} value={editor} onChange={(person) => save({ editorId: person ? Number(person.id) : null })} disabled={busy} hints={hints} /> : story.editor?.name || "None"}
      </Fact>
      <Fact label="Story deadline">
        {/* The date and its Overdue flag share a line when they fit, and line up when they wrap. */}
        <span className="flex flex-wrap items-center gap-x-1">
          {caps.assign ? <DatePicker appearance="value" label="Story deadline" dateOnly value={story.deadline} timezone={timezone} disabled={busy} onChange={(deadline) => save({ deadline })} /> : <>{exactDate(story.deadline, timezone)}</>}
          {overdue ? <span className="text-xs font-medium text-warning">Overdue</span> : null}
        </span>
      </Fact>
      <Fact label="Publication target">
        {caps.assign ? <DatePicker appearance="value" label="Publication target" value={story.plannedPublication} timezone={timezone} disabled={busy} onChange={(plannedPublishAt) => save({ plannedPublishAt })} /> : <>{exactDate(story.plannedPublication, timezone)}</>}
      </Fact>
  </>;
  return <>
    {layout === "stacked" ? facts : <FieldGroup className="gap-2">{facts}</FieldGroup>}
    {update.isError && update.error && workspaceError(update.error).conflict ? <InlineAlert className="col-span-full mt-3" onAction={() => void reload()} actionLabel="Reload">{workspaceError(update.error).message}</InlineAlert> : null}
  </>;
}

/**
 * Article or Video. A video story needs only its YouTube link: the title,
 * thumbnail, duration and everything search engines read are filled in from
 * YouTube and the story itself.
 */
function FormatProperties() {
  const { storyId, client, data, caps, announce, sectionError } = useWorkspace();
  const cache = useWorkspaceCache();
  const settings = normalizeStoryVideoSettings(data.format);
  const [draft, setDraft] = useState(settings.videoUrl);
  useEffect(() => setDraft(settings.videoUrl), [settings.videoUrl]);

  const save = useMutation({
    mutationFn: (input: { format?: StoryFormat; videoUrl?: string }) => client.saveFormat(storyId, input),
    onSuccess: (saved) => { cache.write((current) => applyFormat(current, saved)); announce(saved.format === "video" ? "Format saved: Video." : "Format saved: Article."); },
    onError: (error) => { const failure = workspaceError(error, "The format couldn't be saved. Try again."); toast.error(failure.message); announce(failure.message); }
  });
  if (sectionError("format") || !data.format) return null;

  const commitUrl = () => { if (draft.trim() !== settings.videoUrl) save.mutate({ videoUrl: draft.trim() }); };
  const check = checkVideoUrl(draft);
  const problem = draft === settings.videoUrl ? videoStoryProblem(settings.format, draft) : check.state === "invalid" ? videoStoryProblem("video", draft) : null;
  const known = check.state === "valid" && settings.video?.videoId === check.videoId ? settings.video : null;
  const duration = known ? videoDurationLabel(known.duration) : null;

  return <>
    <Property label="Format">
      {caps.editArticle ? <ToggleGroup aria-label="Format" variant="outline" size="sm" spacing={0} value={[settings.format]} disabled={save.isPending}
        onValueChange={(value) => { const next = value[0] as StoryFormat | undefined; if (next && next !== settings.format) save.mutate({ format: next }); }}>
        {STORY_FORMAT_OPTIONS.map((option) => <ToggleGroupItem key={option.value} value={option.value}>{option.label}</ToggleGroupItem>)}
      </ToggleGroup> : STORY_FORMAT_OPTIONS.find((option) => option.value === settings.format)?.label}
    </Property>
    {settings.format === "video" ? <Property label="YouTube video">
      <div className="flex flex-col gap-2">
        {caps.editArticle ? <Input type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} aria-label="YouTube video" placeholder="Paste a YouTube link" value={draft} disabled={save.isPending}
          aria-invalid={problem ? true : undefined} aria-describedby={problem ? "ws-video-problem" : undefined}
          onChange={(event) => setDraft(event.target.value)} onBlur={commitUrl}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitUrl(); } }} /> : null}
        {problem ? <p id="ws-video-problem" className="text-xs text-destructive">{problem}</p> : null}
        {check.state === "valid" ? <a className="flex items-center gap-3 rounded-lg border p-2 text-sm no-underline hover:bg-muted" href={`https://www.youtube.com/watch?v=${check.videoId}`} target="_blank" rel="noreferrer">
          <img src={known?.thumbnailUrl ?? check.thumbnailUrl} alt="" width={96} height={54} className="aspect-video w-24 flex-none rounded object-cover" />
          <span className="min-w-0">
            <span className="block truncate font-medium text-foreground">{known?.title || "YouTube video"}</span>
            <span className="block text-xs text-muted-foreground">{duration ? `${duration} · ` : ""}Opens on YouTube</span>
          </span>
        </a> : null}
      </div>
    </Property> : null}
  </>;
}

/** A story fact with its label above the value, for a grid of facts (Plan's brief). */
export function StackedProperty({ label, children }: { label: string; children: React.ReactNode }) {
  return <Field aria-label={label} className="min-w-0 gap-0.5">
    <FieldTitle className="text-xs font-normal text-muted-foreground">{label}</FieldTitle>
    <FieldContent className="min-h-7 min-w-0 justify-center text-sm [overflow-wrap:anywhere]">{children}</FieldContent>
  </Field>;
}

/** A story fact as a native horizontal Field: a muted label column, then the value or its control. */
function Property({ label, children }: { label: string; children: React.ReactNode }) {
  return <Field orientation="responsive" aria-label={label} className="min-h-7 @md/field-group:items-center!">
    <FieldTitle className="font-normal text-muted-foreground @md/field-group:w-36 @md/field-group:flex-none!">{label}</FieldTitle>
    <FieldContent className="min-w-0 text-sm [overflow-wrap:anywhere]">{children}</FieldContent>
  </Field>;
}
