"use client";

import { DateTimeField } from "@byline/newsroom-ui/components/date-fields";
import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Switch } from "@byline/newsroom-ui/ui/switch";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { instantToLocal } from "../../domain/dates";
import { DECISION_LABELS, OUTPUT_KINDS, OUTPUT_LABELS, PLAN_DECISIONS, PLAN_LIMITS, type PlanPerson, type PlannedEventDetail } from "../../forward-planning/model";
import { ShellLink } from "../shell/navigation";
import { eventPlanKey, formatWhen, invalidatePlanning, type ForwardPlanningApi, type PlanSave } from "./forward-planning-api";

type Draft = {
  title: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
  location: string;
  decision: string;
  leadId: string;
  notes: string;
  outputs: Array<{ id?: string; kind: string; storyId: string; note: string }>;
};

const NONE = "none";

function draftFrom(item: PlannedEventDetail | null, timeZone: string): Draft {
  return {
    title: item?.private ? item.title : "",
    startAt: item?.private ? instantToLocal(item.startAt, timeZone) : "",
    endAt: item?.private && item.endAt ? instantToLocal(item.endAt, timeZone) : "",
    allDay: Boolean(item?.private && item.allDay),
    location: item?.private ? item.location ?? "" : "",
    decision: item?.decision ?? "undecided",
    leadId: item?.lead ? String(item.lead.id) : NONE,
    notes: item?.notes ?? "",
    outputs: (item?.outputs ?? []).map((output) => ({ id: output.id, kind: output.kind, storyId: output.storyId ? String(output.storyId) : NONE, note: output.note ?? "" }))
  };
}

/**
 * One event and the newsroom's plan for it (`?plan=event-12`, `plan-4` or
 * `new` on the Calendar). Editors decide, assign a lead and set outputs; the
 * lead keeps notes and outputs current; everyone else reads. The event's own
 * title and time stay on the school event; only a private event is edited here.
 */
export function EventPlanSheet({ planKey, api, timeZone, people, stories, admin, onOpenKey, onClose }: {
  planKey: string | null;
  api: ForwardPlanningApi;
  timeZone: string;
  people: PlanPerson[];
  stories: Array<{ id: number; title: string }>;
  admin: string;
  onOpenKey: (key: string) => void;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const creating = planKey === "new";
  const query = useQuery({ queryKey: eventPlanKey(planKey ?? "none"), queryFn: () => api.detail(planKey!), enabled: Boolean(planKey) && !creating, retry: false });
  const item = creating ? null : query.data ?? null;
  const [draft, setDraft] = useState<Draft>(() => draftFrom(null, timeZone));
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => { setDraft(draftFrom(item, timeZone)); }, [item?.key, item?.updatedAt, creating, timeZone]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: async (input: PlanSave) => (item?.planId ? api.update(item.planId, input) : api.create(input)),
    onSuccess: async (saved) => {
      await invalidatePlanning(client);
      toast.success(item?.planId ? "Plan saved" : "Coverage planned");
      if (saved.key !== planKey) onOpenKey(saved.key);
    },
    onError: (error) => toast.error("The plan wasn't saved", { description: (error as Error).message })
  });
  const acknowledge = useMutation({
    mutationFn: () => api.acknowledge(item!.planId!),
    onSuccess: async () => { await invalidatePlanning(client); toast.success("Change acknowledged"); },
    onError: (error) => toast.error("Couldn't acknowledge the change", { description: (error as Error).message })
  });
  const remove = useMutation({
    mutationFn: () => api.remove(item!.planId!),
    onSuccess: async () => { await invalidatePlanning(client); toast.success("Plan removed"); onClose(); },
    onError: (error) => toast.error("The plan wasn't removed", { description: (error as Error).message })
  });

  const editor = creating || Boolean(item?.can.edit || item?.can.plan);
  const outputsEditable = creating || editor || Boolean(item?.can.editOutputs);
  const readOnly = !editor && !outputsEditable;
  const pending = save.isPending || acknowledge.isPending || remove.isPending;
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));
  const leadItems = [{ value: NONE, label: "No lead yet" }, ...people.map((person) => ({ value: String(person.id), label: person.name }))];
  const storyItems = [{ value: NONE, label: "No story yet" }, ...stories.map((story) => ({ value: String(story.id), label: story.title }))];
  const decisionItems = PLAN_DECISIONS.map((value) => ({ value, label: DECISION_LABELS[value] }));
  const kindItems = OUTPUT_KINDS.map((value) => ({ value, label: OUTPUT_LABELS[value] }));

  const submit = () => {
    const outputs = draft.outputs.map((row) => ({ ...(row.id ? { id: row.id } : {}), kind: row.kind, storyId: row.storyId === NONE ? null : Number(row.storyId), note: row.note.trim() || null }));
    const editorFields: PlanSave = editor ? { decision: draft.decision, leadId: draft.leadId === NONE ? null : Number(draft.leadId) } : {};
    const privateFields: PlanSave = editor && (creating || item?.private) ? { title: draft.title, startAt: draft.startAt || null, endAt: draft.endAt || null, allDay: draft.allDay, location: draft.location || null } : {};
    save.mutate({ ...editorFields, ...privateFields, ...(item && !item.planId && item.eventId ? { eventId: item.eventId } : {}), notes: draft.notes.trim() || null, outputs, expectedUpdatedAt: item?.updatedAt ?? null });
  };

  const missing = !creating && query.isError;
  const title = creating ? "Plan a private event" : item?.title ?? (missing ? "Event not found" : "Event");

  return (
    <Sheet open={Boolean(planKey)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-lg" data-event-plan-sheet="">
        <SheetHeader className="border-b pr-12">
          <SheetTitle className="[overflow-wrap:anywhere]">{title}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {creating ? "Only the newsroom sees private events. They never reach the public site." : item ? <>
              <span>{formatWhen(item.startAt, item.endAt, item.allDay, timeZone)}</span>
              <Badge variant="outline">{item.private ? "Private event" : item.eventType || "School event"}</Badge>
              {item.cancelled ? <Badge variant="destructive">Cancelled</Badge> : null}
              {item.decision ? <Badge variant={item.decision === "cover" ? "default" : "secondary"}>{DECISION_LABELS[item.decision]}</Badge> : <Badge variant="secondary">No plan yet</Badge>}
            </> : missing ? (query.error as Error).message : null}
          </SheetDescription>
        </SheetHeader>

        {!creating && query.isPending ? <div className="grid gap-2 p-4"><Skeleton className="h-6" /><Skeleton className="h-24" /></div> : null}

        {creating || item ? (
          <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto p-4">
            {item?.location && !item.private ? <p className="text-sm text-muted-foreground">{item.location}</p> : null}

            {item?.change ? <InlineAlert title={item.change.cancelled ? "This event was cancelled" : "This event moved"} actionLabel={item.can.edit ? "Got it" : undefined} onAction={item.can.edit ? () => acknowledge.mutate() : undefined}>
              {item.change.moved && item.change.previousStartAt ? `It was planned for ${formatWhen(item.change.previousStartAt, null, item.allDay, timeZone)}. ` : null}
              {item.affectedAppointments.length ? "These appointments may need moving or cancelling:" : "Check the plan's outputs and appointments."}
              {item.affectedAppointments.length ? <ul className="mt-2 grid gap-1">{item.affectedAppointments.map((appointment) => <li key={appointment.id}><ShellLink className="underline underline-offset-4" href={`${admin}/collections/stories/${appointment.storyId}?appointment=${appointment.id}`}>{appointment.title}</ShellLink> · {appointment.storyTitle} · {formatWhen(appointment.startAt, null, false, timeZone)}</li>)}</ul> : null}
            </InlineAlert> : null}

            {item && !item.planId && !item.can.plan ? <p className="text-sm text-muted-foreground">Nobody has planned coverage of this event yet. Editors decide whether to cover it.</p> : null}

            {!readOnly && (creating || item?.can.plan || item?.planId) ? (
              <FieldGroup className="gap-4">
                {editor && (creating || item?.private) ? <>
                  <Field><FieldLabel htmlFor="plan-title">Event</FieldLabel><Input id="plan-title" value={draft.title} maxLength={PLAN_LIMITS.title} placeholder="Varsity scrimmage, closed board meeting…" onChange={(event) => set("title", event.target.value)} /></Field>
                  <Field orientation="horizontal"><Switch id="plan-all-day" checked={draft.allDay} onCheckedChange={(checked) => set("allDay", Boolean(checked))} /><FieldLabel htmlFor="plan-all-day">All day</FieldLabel></Field>
                  <DateTimeField label="Starts" value={draft.startAt} onChange={(value) => set("startAt", value)} timeZone={timeZone} clearable={false} />
                  {!draft.allDay ? <DateTimeField label="Ends" optional value={draft.endAt} onChange={(value) => set("endAt", value)} timeZone={timeZone} /> : null}
                  <Field><FieldLabel htmlFor="plan-location">Location</FieldLabel><Input id="plan-location" value={draft.location} maxLength={PLAN_LIMITS.location} onChange={(event) => set("location", event.target.value)} /></Field>
                </> : null}

                {editor ? <div className="grid gap-4 sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor="plan-decision">Decision</FieldLabel>
                    <Select items={decisionItems} value={draft.decision} onValueChange={(value) => { if (value) set("decision", String(value)); }}>
                      <SelectTrigger id="plan-decision" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>{decisionItems.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="plan-lead">Lead</FieldLabel>
                    <Select items={leadItems} value={draft.leadId} onValueChange={(value) => { if (value) set("leadId", String(value)); }}>
                      <SelectTrigger id="plan-lead" className="w-full"><SelectValue /></SelectTrigger>
                      <SelectContent>{leadItems.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
                    </Select>
                  </Field>
                </div> : item?.lead ? <p className="text-sm">Lead: <span className="font-medium">{item.lead.name}</span></p> : null}

                <Field>
                  <FieldLabel>Outputs</FieldLabel>
                  <FieldDescription>What coverage produces. Link each one to its story once it exists.</FieldDescription>
                  <ul className="grid gap-2">
                    {draft.outputs.map((row, index) => (
                      <li key={row.id ?? `new-${index}`} className="grid gap-2 rounded-lg border p-2 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-start">
                        <Select items={kindItems} value={row.kind} onValueChange={(value) => { if (value) set("outputs", draft.outputs.map((entry, at) => (at === index ? { ...entry, kind: String(value) } : entry))); }}>
                          <SelectTrigger aria-label="Output" className="w-full"><SelectValue /></SelectTrigger>
                          <SelectContent>{kindItems.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
                        </Select>
                        <div className="grid min-w-0 gap-2">
                          <Select items={storyItems} value={row.storyId} onValueChange={(value) => { if (value) set("outputs", draft.outputs.map((entry, at) => (at === index ? { ...entry, storyId: String(value) } : entry))); }}>
                            <SelectTrigger aria-label="Story" className="w-full min-w-0"><SelectValue /></SelectTrigger>
                            <SelectContent>{storyItems.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
                          </Select>
                          <Input aria-label="Note" placeholder="Note (optional)" value={row.note} maxLength={PLAN_LIMITS.outputNote} onChange={(event) => set("outputs", draft.outputs.map((entry, at) => (at === index ? { ...entry, note: event.target.value } : entry)))} />
                        </div>
                        <Button type="button" variant="ghost" size="icon" aria-label="Remove output" onClick={() => set("outputs", draft.outputs.filter((_, at) => at !== index))}><X aria-hidden="true" /></Button>
                      </li>
                    ))}
                  </ul>
                  {draft.outputs.length < PLAN_LIMITS.outputs ? <div><Button type="button" variant="outline" size="sm" onClick={() => set("outputs", [...draft.outputs, { kind: draft.outputs.length ? "recap" : "preview", storyId: NONE, note: "" }])}><Plus data-icon="inline-start" />Add output</Button></div> : null}
                </Field>

                <Field><FieldLabel htmlFor="plan-notes">Notes</FieldLabel><Textarea id="plan-notes" rows={3} value={draft.notes} maxLength={PLAN_LIMITS.notes} placeholder="Credentials, parking, who to ask for…" onChange={(event) => set("notes", event.target.value)} /></Field>
              </FieldGroup>
            ) : item?.planId ? (
              <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Lead</dt><dd>{item.lead?.name ?? "No lead yet"}</dd>
                <dt className="text-muted-foreground">Outputs</dt><dd>{item.outputs.length ? item.outputs.map((output) => <span key={output.id} className="block">{OUTPUT_LABELS[output.kind]}{output.storyTitle ? ` · ${output.storyTitle}` : ""}{output.note ? ` · ${output.note}` : ""}</span>) : "None yet"}</dd>
                {item.notes ? <><dt className="text-muted-foreground">Notes</dt><dd className="whitespace-pre-line">{item.notes}</dd></> : null}
              </dl>
            ) : null}
          </div>
        ) : null}

        {(creating || item) && !readOnly && (creating || item?.can.plan || item?.planId) ? <SheetFooter className="flex-row flex-wrap border-t">
          <Button type="button" disabled={pending || (editor && (creating || item?.private) && (!draft.title.trim() || !draft.startAt))} onClick={submit}>{item?.planId ? "Save plan" : creating ? "Add event" : "Plan coverage"}</Button>
          {item?.planId && item.can.edit ? <Button type="button" variant="ghost" className="ml-auto text-destructive" disabled={pending} onClick={() => setConfirmDelete(true)}><Trash2 data-icon="inline-start" />Remove plan</Button> : null}
        </SheetFooter> : null}

        <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove this plan?</AlertDialogTitle>
              <AlertDialogDescription>{item?.private ? "This private event and its plan will be removed." : "The school event stays on the calendar; only the newsroom's plan for it is removed."} Linked stories are not changed.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep it</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove.mutate()}>Remove plan</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SheetContent>
    </Sheet>
  );
}
