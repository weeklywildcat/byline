"use client";

import { DateTimeField } from "@byline/newsroom-ui/components/date-fields";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@byline/newsroom-ui/ui/field";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarPlus } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { instantToLocal } from "../../domain/dates";
import { MEETING_STATUS_LABELS, seriesLabel, type ActionItem, type AgendaItem, type MeetingDetail, type MeetingInput, type MeetingPerson, type MeetingStatus } from "../../meetings/model";
import { ShellLink } from "../shell/navigation";
import { formatWhen } from "./forward-planning-api";
import { invalidateMeeting, meetingKey, type MeetingsApi } from "./meetings-api";

type Details = { title: string; startAt: string; endAt: string; series: string; location: string; attendeeIds: number[] };
const NOBODY = "none";
const TONE: Record<string, { label: string; variant: "destructive" | "secondary" | "outline" }> = {
  overdue: { label: "Overdue", variant: "destructive" },
  blocked: { label: "Blocked", variant: "destructive" },
  changed: { label: "Changed", variant: "secondary" },
  undecided: { label: "Undecided", variant: "outline" },
  due: { label: "Due", variant: "outline" }
};

function detailsFrom(meeting: MeetingDetail | null, timeZone: string, me: number): Details {
  return {
    title: meeting?.title ?? "Budget meeting",
    startAt: meeting ? instantToLocal(meeting.startAt, timeZone) : "",
    endAt: meeting?.endAt ? instantToLocal(meeting.endAt, timeZone) : "",
    series: meeting?.series ?? "",
    location: meeting?.location ?? "",
    attendeeIds: meeting ? meeting.attendees.map((person) => person.id) : [me]
  };
}

/**
 * One newsroom meeting beside the Calendar (`?meeting=12`, or `new`). The
 * agenda is read live from pitches, coverage decisions, overdue and blocked
 * work and Project milestones; action items are ordinary tasks, so they show
 * in Assignments; open ones from earlier meetings in the series carry forward.
 */
export function MeetingSheet({ meetingParam, api, timeZone, admin, me, people, onOpen, onClose }: {
  meetingParam: string | null;
  api: MeetingsApi;
  timeZone: string;
  admin: string;
  me: number;
  /** Everyone who can attend, for a new meeting (an open one brings its own). */
  people: MeetingPerson[];
  onOpen: (id: number) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const creating = meetingParam === "new";
  const id = creating ? 0 : Number(meetingParam);
  const open = creating || (Number.isSafeInteger(id) && id > 0);
  const query = useQuery({ queryKey: meetingKey(id), queryFn: () => api.detail(id), enabled: open && !creating, retry: false });
  const meeting = creating ? null : query.data ?? null;
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { setEditing(false); }, [meetingParam]);

  const failed = (what: string) => (error: unknown) => toast.error(what, { description: (error as Error).message });
  const saved = async (detail: MeetingDetail, message?: string) => {
    await invalidateMeeting(client, detail);
    if (message) toast.success(message);
  };
  const create = useMutation({ mutationFn: (input: MeetingInput) => api.create(input), onSuccess: async (detail) => { await saved(detail, "Meeting scheduled"); onOpen(detail.id); }, onError: failed("Couldn't schedule the meeting") });
  const update = useMutation({ mutationFn: (input: MeetingInput) => api.update(id, input), onSuccess: async (detail) => { await saved(detail, "Meeting saved"); setEditing(false); }, onError: failed("Couldn't save the meeting") });
  const next = useMutation({ mutationFn: () => api.next(id), onSuccess: async (detail) => { await saved(detail, "Next meeting scheduled"); onOpen(detail.id); }, onError: failed("Couldn't schedule the next meeting") });
  const remove = useMutation({ mutationFn: () => api.remove(id), onSuccess: async () => { await invalidateMeeting(client); toast.success("Meeting removed. Its action items stay in Assignments."); onClose(); }, onError: failed("Couldn't remove the meeting") });

  const href = (path: string) => `${admin}${path}`;
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg" data-meeting-sheet="">
        <SheetHeader className="border-b">
          <SheetTitle>{creating ? "Schedule a meeting" : meeting?.title ?? "Meeting"}</SheetTitle>
          <SheetDescription>
            {creating ? "Its agenda builds itself from pitches, coverage decisions, overdue work and Project milestones." : meeting ? [formatWhen(meeting.startAt, meeting.endAt, false, timeZone), meeting.location, meeting.series ? `Series: ${seriesLabel(meeting.series)}` : ""].filter(Boolean).join(" · ") : "Loading…"}
          </SheetDescription>
        </SheetHeader>
        {/* Keyed by meeting, so moving to another one (Schedule next week) starts its forms and scroll afresh. */}
        <div key={meetingParam ?? "none"} className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-4">
          {query.isError ? <InlineAlert onAction={() => void query.refetch()}>{(query.error as Error).message}</InlineAlert> : null}
          {!creating && query.isPending ? <Skeleton className="h-64" /> : null}
          {creating || editing ? (
            <DetailsForm
              key={meeting?.updatedAt ?? "new"}
              initial={detailsFrom(meeting, timeZone, me)}
              people={meeting?.people ?? people}
              seriesOptions={meeting?.seriesOptions ?? []}
              timeZone={timeZone}
              pending={create.isPending || update.isPending}
              meeting={meeting}
              onCancel={creating ? onClose : () => setEditing(false)}
              onSave={(details, status) => {
                const input: MeetingInput = { ...details, endAt: details.endAt || null, series: details.series || null, location: details.location || null, ...(status ? { status } : {}) };
                if (creating) create.mutate(input);
                else update.mutate({ ...input, expectedUpdatedAt: meeting!.updatedAt });
              }}
            />
          ) : null}
          {meeting && !editing ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={meeting.status === "cancelled" ? "destructive" : meeting.status === "held" ? "secondary" : "outline"}>{MEETING_STATUS_LABELS[meeting.status]}</Badge>
                <span className="text-sm text-muted-foreground">{meeting.attendees.length ? meeting.attendees.map((person) => person.name).join(", ") : "No attendees yet"}</span>
              </div>
              <Agenda meeting={meeting} href={href} />
              <ActionItems meeting={meeting} api={api} timeZone={timeZone} me={me} href={href} />
              <Decisions meeting={meeting} api={api} timeZone={timeZone} />
              <Notes meeting={meeting} api={api} />
            </>
          ) : null}
        </div>
        {meeting && !editing && meeting.can.edit ? (
          <SheetFooter className="flex-row flex-wrap border-t">
            <Button variant="outline" onClick={() => setEditing(true)}>Edit details</Button>
            <Button variant="outline" disabled={next.isPending} onClick={() => next.mutate()}><CalendarPlus data-icon="inline-start" aria-hidden="true" />Schedule next week</Button>
            <Button variant="ghost" className="text-destructive sm:ml-auto" onClick={() => setConfirmDelete(true)}>Remove</Button>
          </SheetFooter>
        ) : null}
      </SheetContent>
      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this meeting?</AlertDialogTitle>
            <AlertDialogDescription>Its notes and decisions go with it. Its action items stay in Assignments as ordinary tasks.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => remove.mutate()}>Remove meeting</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Sheet>
  );
}

function DetailsForm({ initial, people, seriesOptions, timeZone, pending, meeting, onCancel, onSave }: {
  initial: Details;
  people: MeetingPerson[];
  seriesOptions: string[];
  timeZone: string;
  pending: boolean;
  meeting: MeetingDetail | null;
  onCancel: () => void;
  onSave: (details: Details, status?: MeetingStatus) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [status, setStatus] = useState<MeetingStatus>(meeting?.status ?? "scheduled");
  const [attempted, setAttempted] = useState(false);
  const set = <K extends keyof Details>(key: K, value: Details[K]) => setDraft((old) => ({ ...old, [key]: value }));
  const missing = !draft.title.trim() ? "Name the meeting." : !draft.startAt ? "Choose when it starts." : null;
  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); setAttempted(true); if (!missing) onSave(draft, meeting ? status : undefined); }}>
      <FieldGroup>
        <Field data-invalid={attempted && !draft.title.trim() ? true : undefined}>
          <FieldLabel htmlFor="meeting-title">Meeting</FieldLabel>
          <Input id="meeting-title" value={draft.title} maxLength={160} onChange={(event) => set("title", event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <DateTimeField label="Starts" value={draft.startAt} onChange={(value) => set("startAt", value ?? "")} timeZone={timeZone} clearable={false} error={attempted && !draft.startAt ? "Choose when it starts." : undefined} />
          <DateTimeField label="Ends" optional value={draft.endAt} onChange={(value) => set("endAt", value ?? "")} timeZone={timeZone} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="meeting-series">Series</FieldLabel>
            <Input id="meeting-series" list="meeting-series-options" value={draft.series} maxLength={80} placeholder="weekly-budget" onChange={(event) => set("series", event.target.value)} />
            <datalist id="meeting-series-options">{seriesOptions.map((key) => <option key={key} value={key}>{seriesLabel(key)}</option>)}</datalist>
            <FieldDescription>Meetings in the same series carry open action items forward.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="meeting-location">Where</FieldLabel>
            <Input id="meeting-location" value={draft.location} maxLength={160} placeholder="Newsroom" onChange={(event) => set("location", event.target.value)} />
          </Field>
        </div>
        {meeting ? (
          <Field>
            <FieldLabel htmlFor="meeting-status">Status</FieldLabel>
            <Select value={status} onValueChange={(value) => setStatus(value as MeetingStatus)} items={Object.entries(MEETING_STATUS_LABELS).map(([value, label]) => ({ value, label }))}>
              <SelectTrigger id="meeting-status" className="w-full sm:w-48"><SelectValue /></SelectTrigger>
              <SelectContent>{Object.entries(MEETING_STATUS_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </Field>
        ) : null}
        <FieldSet>
          <FieldLegend variant="label">Attendees</FieldLegend>
          <FieldDescription>Attendees keep the notes and record decisions. Everyone in the newsroom can read the meeting.</FieldDescription>
          <div className="grid max-h-56 gap-1 overflow-y-auto rounded-md border p-2 sm:grid-cols-2" data-meeting-attendees="">
            {people.map((person) => {
              const checked = draft.attendeeIds.includes(person.id);
              return (
                <label key={person.id} className="flex min-h-9 items-center gap-2 rounded px-1 text-sm pointer-coarse:min-h-11">
                  <Checkbox checked={checked} onCheckedChange={(value) => set("attendeeIds", value === true ? [...draft.attendeeIds, person.id] : draft.attendeeIds.filter((other) => other !== person.id))} />
                  {person.name}
                </label>
              );
            })}
          </div>
        </FieldSet>
      </FieldGroup>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>{meeting ? "Save" : "Schedule meeting"}</Button>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}{count !== undefined ? <span className="ml-2 font-normal text-muted-foreground">{count}</span> : null}</h3>
      {children}
    </section>
  );
}

function AgendaList({ items, href, empty }: { items: AgendaItem[]; href: (path: string) => string; empty: string }) {
  if (!items.length) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ItemGroup className="gap-0">
      {items.map((item) => (
        <Item key={item.id} size="sm" render={<ShellLink href={href(item.path)} />}>
          <ItemContent>
            <ItemTitle className="line-clamp-1">{item.title}</ItemTitle>
            <ItemDescription className="line-clamp-1">{item.detail}</ItemDescription>
          </ItemContent>
          {item.tone ? <Badge variant={TONE[item.tone]!.variant}>{TONE[item.tone]!.label}</Badge> : null}
        </Item>
      ))}
    </ItemGroup>
  );
}

function Agenda({ meeting, href }: { meeting: MeetingDetail; href: (path: string) => string }) {
  const a = meeting.agenda;
  return (
    <section className="flex flex-col gap-5 rounded-lg border p-3" aria-labelledby="meeting-agenda" data-meeting-agenda="">
      <div>
        <h2 id="meeting-agenda" className="text-base font-semibold">Agenda</h2>
        <p className="text-sm text-muted-foreground">Read live for the meeting&rsquo;s day and the two weeks after it.</p>
      </div>
      {a.carriedForward.length ? (
        <Section title="Carried forward" count={a.carriedForward.length}>
          <ItemGroup className="gap-0">{a.carriedForward.map((item) => <ActionRow key={item.id} item={item} href={href} carried />)}</ItemGroup>
        </Section>
      ) : null}
      <Section title="Needs attention" count={a.attention.length}><AgendaList items={a.attention} href={href} empty="Nothing overdue or blocked." /></Section>
      <Section title="Coverage to decide" count={a.coverage.length}><AgendaList items={a.coverage} href={href} empty="Every upcoming event has a decision." /></Section>
      <Section title="Pitches" count={a.pitches.length}><AgendaList items={a.pitches} href={href} empty="No open pitches." /></Section>
      <Section title="Project milestones" count={a.milestones.length}><AgendaList items={a.milestones} href={href} empty="No Project milestones due." /></Section>
    </section>
  );
}

function ActionRow({ item, href, carried = false }: { item: ActionItem; href: (path: string) => string; carried?: boolean }) {
  const detail = [item.assignee?.name ?? "Unassigned", item.due ? `due ${new Date(item.due).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : "", carried ? `from ${item.meeting.title}, ${new Date(item.meeting.startAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : ""].filter(Boolean).join(" · ");
  return (
    <Item size="sm" render={<ShellLink href={href(item.path)} />}>
      <ItemContent>
        <ItemTitle className={item.done ? "text-muted-foreground line-through" : undefined}>{item.title}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
      {item.done ? <Badge variant="secondary">Done</Badge> : null}
    </Item>
  );
}

function ActionItems({ meeting, api, timeZone, me, href }: { meeting: MeetingDetail; api: MeetingsApi; timeZone: string; me: number; href: (path: string) => string }) {
  const client = useQueryClient();
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState(meeting.can.assignOthers ? NOBODY : String(me));
  const [due, setDue] = useState("");
  const add = useMutation({
    mutationFn: () => api.addItem(meeting.id, { title, assigneeId: assignee === NOBODY ? null : Number(assignee), dueAt: due || null }),
    onSuccess: async (detail) => { await invalidateMeeting(client, detail); setTitle(""); setDue(""); toast.success("Action item added. It's in Assignments."); },
    onError: (error) => toast.error("Couldn't add the action item", { description: (error as Error).message })
  });
  const choices = meeting.can.assignOthers ? meeting.people : meeting.people.filter((person) => person.id === me);
  return (
    <Section title="Action items" count={meeting.actionItems.length}>
      {meeting.actionItems.length ? <ItemGroup className="gap-0">{meeting.actionItems.map((item) => <ActionRow key={item.id} item={item} href={href} />)}</ItemGroup> : <p className="text-sm text-muted-foreground">No action items yet. Each one becomes a task in Assignments.</p>}
      {meeting.can.addItems ? (
        <form className="mt-1 flex flex-col gap-3 rounded-md border p-3" onSubmit={(event) => { event.preventDefault(); if (title.trim()) add.mutate(); }}>
          <Field>
            <FieldLabel htmlFor="action-item-title">New action item</FieldLabel>
            <Input id="action-item-title" value={title} maxLength={160} placeholder="Ask the AD for sideline passes" onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="action-item-assignee">Who</FieldLabel>
              <Select value={assignee} onValueChange={(value) => setAssignee(String(value))} items={[...(meeting.can.assignOthers ? [{ value: NOBODY, label: "Unassigned" }] : []), ...choices.map((person) => ({ value: String(person.id), label: person.name }))]}>
                <SelectTrigger id="action-item-assignee" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {meeting.can.assignOthers ? <SelectItem value={NOBODY}>Unassigned</SelectItem> : null}
                  {choices.map((person) => <SelectItem key={person.id} value={String(person.id)}>{person.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </Field>
            <DateTimeField label="Due" optional value={due} onChange={(value) => setDue(value ?? "")} timeZone={timeZone} />
          </div>
          <div><Button type="submit" size="sm" disabled={!title.trim() || add.isPending}>Add action item</Button></div>
        </form>
      ) : null}
    </Section>
  );
}

function Decisions({ meeting, api, timeZone }: { meeting: MeetingDetail; api: MeetingsApi; timeZone: string }) {
  const client = useQueryClient();
  const [text, setText] = useState("");
  const decide = useMutation({
    mutationFn: () => api.decide(meeting.id, text.trim()),
    onSuccess: async (detail) => { await invalidateMeeting(client, detail); setText(""); toast.success("Decision recorded"); },
    onError: (error) => toast.error("Couldn't record the decision", { description: (error as Error).message })
  });
  const decisions = [...meeting.decisions].reverse();
  return (
    <Section title="Decisions" count={decisions.length}>
      {meeting.can.notes ? (
        <form className="flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) decide.mutate(); }}>
          <Field>
            <FieldLabel htmlFor="meeting-decision" className="sr-only">New decision</FieldLabel>
            <Textarea id="meeting-decision" rows={2} maxLength={2000} value={text} placeholder="We decided to…" onChange={(event) => setText(event.target.value)} />
            <FieldDescription>Decisions are permanent. To change course, record a new one.</FieldDescription>
          </Field>
          <div><Button type="submit" size="sm" disabled={!text.trim() || decide.isPending}>Record decision</Button></div>
        </form>
      ) : null}
      {decisions.length ? (
        <ItemGroup className="gap-0">
          {decisions.map((d) => (
            <Item key={d.id} size="sm">
              <ItemContent>
                <ItemTitle className="line-clamp-none font-normal whitespace-pre-wrap">{d.text}</ItemTitle>
                <ItemDescription>{[d.decidedBy?.name, d.decidedAt ? formatWhen(d.decidedAt, null, false, timeZone) : ""].filter(Boolean).join(" · ")}</ItemDescription>
              </ItemContent>
            </Item>
          ))}
        </ItemGroup>
      ) : <p className="text-sm text-muted-foreground">No decisions recorded yet.</p>}
    </Section>
  );
}

function Notes({ meeting, api }: { meeting: MeetingDetail; api: MeetingsApi }) {
  const client = useQueryClient();
  const [notes, setNotes] = useState(meeting.notes);
  // The server's notes this edit started from, and the copy they came in.
  const [baseNotes, setBaseNotes] = useState(meeting.notes);
  const [base, setBase] = useState(meeting.updatedAt);
  // A newer copy replaces the text only when nothing is being edited. A change
  // elsewhere in the meeting (a decision) moves the base on; a change to the
  // notes themselves leaves it, so saving over them is a conflict.
  useEffect(() => {
    const editing = notes !== baseNotes;
    if (!editing) setNotes(meeting.notes);
    if (!editing || meeting.notes === baseNotes) { setBaseNotes(meeting.notes); setBase(meeting.updatedAt); }
  }, [meeting.notes, meeting.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = useMutation({
    mutationFn: () => api.update(meeting.id, { notes, expectedUpdatedAt: base }),
    onSuccess: async (detail) => { setBaseNotes(detail.notes); setBase(detail.updatedAt); await invalidateMeeting(client, detail); toast.success("Notes saved"); },
    onError: (error) => toast.error("Couldn't save the notes", { description: (error as Error).message })
  });
  const dirty = notes !== meeting.notes;
  if (!meeting.can.notes) return <Section title="Notes"><p className="text-sm whitespace-pre-wrap">{meeting.notes || <span className="text-muted-foreground">No notes yet.</span>}</p></Section>;
  return (
    <Section title="Notes">
      <Field>
        <FieldLabel htmlFor="meeting-notes" className="sr-only">Meeting notes</FieldLabel>
        <Textarea id="meeting-notes" rows={6} maxLength={20000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="What was discussed" />
        <FieldDescription>Newsroom-only. Never on the public site or in calendar feeds.</FieldDescription>
      </Field>
      <div><Button size="sm" variant={dirty ? "default" : "outline"} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>Save notes</Button></div>
    </Section>
  );
}
