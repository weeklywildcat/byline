"use client";

import { InlineAlert } from "@byline/newsroom-ui/components/inline-alert";
import { WorkStatusBadge, type WorkIntensity, type WorkKind } from "@byline/newsroom-ui/components/work-status-badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@byline/newsroom-ui/ui/sheet";
import { Skeleton } from "@byline/newsroom-ui/ui/skeleton";
import { Textarea } from "@byline/newsroom-ui/ui/textarea";
import { ArrowUpRight, Check, CircleCheck, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import {
  awaitingAcknowledgment,
  isOverdue,
  nextAction,
  STATE_LABELS,
  type Assignment,
  type AssignmentAction,
  type AssignmentKind,
  type AssignmentPerson,
  type AssignmentState,
  type Clock
} from "../../assignments/model";
import { ShellLink } from "../shell/navigation";
import { formatDay } from "../story/parts";

/** The badge hue says what kind of work it is; intensity says whether a person must act. Never colour alone. */
const HUE: Record<AssignmentKind, WorkKind> = { story: "editorial", task: "task", reporting: "reporting", media: "production", review: "editorial", distribution: "publication" };
const INTENSITY: Record<AssignmentState, WorkIntensity> = { todo: "active", "in-progress": "active", blocked: "action", "awaiting-review": "action", done: "settled", cancelled: "settled" };

export function StateBadge({ row }: { row: Pick<Assignment, "kind" | "state" | "statusLabel"> }) {
  return <WorkStatusBadge kind={HUE[row.kind]} intensity={INTENSITY[row.state]} title={STATE_LABELS[row.state]}>{row.statusLabel}</WorkStatusBadge>;
}

const WHERE: Record<Assignment["source"], string> = {
  story: "Open the Story",
  task: "Open where it lives",
  appointment: "Open in the Story's reporting",
  interview: "Open in the Collection",
  production: "Open in the Story",
  review: "Open the review",
  distribution: "Open the distribution"
};

type RunInput = { action: AssignmentAction; assigneeId?: number | null; reason?: string };

export function AssignmentSheet({ item, loading, missing, admin, clock, viewerId, people, pending, onRun, onClose }: {
  item: Assignment | null;
  loading: boolean;
  missing: boolean;
  admin: string;
  clock: Clock;
  viewerId: number;
  people: AssignmentPerson[];
  pending: boolean;
  onRun: (input: RunInput) => void;
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  useEffect(() => setReason(item?.blockedReason ?? ""), [item?.id, item?.blockedReason]);
  const open = loading || missing || item !== null;
  const assignees = [{ value: "none", label: "No one" }, ...people.map((person) => ({ value: String(person.id), label: person.id === viewerId ? `${person.name} (you)` : person.name }))];
  const standaloneTask = item?.source === "task" && item.path.startsWith("/assignments");

  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <SheetContent side="right" className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader className="border-b pr-12">
          <SheetTitle className="[overflow-wrap:anywhere]">{item?.title ?? (missing ? "Assignment not found" : "Assignment")}</SheetTitle>
          <SheetDescription className="flex flex-wrap items-center gap-2">
            {item ? <><span>{item.typeLabel}</span><StateBadge row={item} /></> : missing ? "It may have been completed, removed, or reassigned away from you." : null}
          </SheetDescription>
        </SheetHeader>
        {loading && !item ? <div className="grid gap-2 p-4"><Skeleton className="h-6" /><Skeleton className="h-6" /></div> : null}
        {item ? (
          <div className="grid min-h-0 flex-1 content-start gap-5 overflow-y-auto p-4">
            <dl className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">
              <dt className="text-muted-foreground">Assigned to</dt>
              <dd>{item.assignees.length ? item.assignees.map((person) => {
                const acknowledged = item.acknowledgedIds?.includes(person.id);
                return <span key={person.id} className="block">{person.name}{item.acknowledgedIds !== null ? <span className="text-xs text-muted-foreground">{acknowledged ? " · acknowledged" : " · not yet acknowledged"}</span> : null}</span>;
              }) : <span className="font-medium text-warning">No one</span>}</dd>
              <dt className="text-muted-foreground">Due</dt>
              <dd className={isOverdue(item, clock) ? "font-medium text-destructive" : undefined}>{item.due ? `${isOverdue(item, clock) ? "Overdue · " : ""}${formatDay(item.due, clock.timeZone)}` : item.unscheduled ? "Not scheduled yet" : "No date"}</dd>
              {item.story && item.source !== "story" ? <><dt className="text-muted-foreground">Story</dt><dd className="[overflow-wrap:anywhere]">{item.story.name}</dd></> : null}
              {item.projects.length ? <><dt className="text-muted-foreground">Project</dt><dd className="[overflow-wrap:anywhere]">{item.projects.map((project) => project.name).join(", ")}</dd></> : null}
              {item.section ? <><dt className="text-muted-foreground">Section</dt><dd>{item.section.name}</dd></> : null}
              {item.priority && item.priority !== "normal" ? <><dt className="text-muted-foreground">Priority</dt><dd className="capitalize">{item.priority}</dd></> : null}
            </dl>

            {item.state === "blocked" && item.blockedReason ? <InlineAlert title="Blocked">{item.blockedReason}</InlineAlert> : null}

            {awaitingAcknowledgment(item, viewerId) ? <div className="grid gap-2 rounded-lg border p-3">
              <p className="text-sm">Let whoever assigned this know you have it.</p>
              <Button type="button" disabled={pending} onClick={() => onRun({ action: "acknowledge" })}><Check data-icon="inline-start" />Acknowledge</Button>
            </div> : null}

            <FieldGroup className="gap-4">
              {item.can.assign ? <Field>
                <FieldLabel htmlFor="assignment-assignee">Assignee</FieldLabel>
                <Select items={assignees} value={item.assignees[0] ? String(item.assignees[0].id) : "none"} onValueChange={(value) => { if (value) onRun({ action: "assign", assigneeId: value === "none" ? null : Number(value) }); }}>
                  <SelectTrigger id="assignment-assignee" className="w-full" disabled={pending}><SelectValue /></SelectTrigger>
                  <SelectContent>{assignees.map((entry) => <SelectItem key={entry.value} value={entry.value}>{entry.label}</SelectItem>)}</SelectContent>
                </Select>
                {item.assignees.length > 1 ? <FieldDescription>Choosing one person replaces everyone assigned.</FieldDescription> : null}
              </Field> : null}
              {item.can.block ? <Field>
                <FieldLabel htmlFor="assignment-blocked">Blocked by</FieldLabel>
                <Textarea id="assignment-blocked" value={reason} maxLength={280} rows={2} placeholder="What is this waiting on?" onChange={(event) => setReason(event.target.value)} />
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" disabled={pending || !reason.trim() || reason.trim() === item.blockedReason} onClick={() => onRun({ action: "block", reason })}>{item.blockedReason ? "Update" : "Mark blocked"}</Button>
                  {item.blockedReason ? <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => onRun({ action: "unblock" })}>Unblock</Button> : null}
                </div>
              </Field> : null}
            </FieldGroup>
            {!item.can.assign && !item.can.block && !item.can.complete ? <p className="text-sm text-muted-foreground">{nextAction(item, viewerId, clock) ?? "Work on this"} where it lives.</p> : null}
          </div>
        ) : null}
        {item ? <SheetFooter className="flex-row flex-wrap border-t">
          {item.can.complete ? <Button type="button" disabled={pending} onClick={() => onRun({ action: "complete" })}><CircleCheck data-icon="inline-start" />{item.source === "production" ? "Mark done" : "Complete"}</Button> : null}
          {item.can.reopen ? <Button type="button" variant="outline" disabled={pending} onClick={() => onRun({ action: "reopen" })}><RotateCcw data-icon="inline-start" />Reopen</Button> : null}
          {!standaloneTask ? <ShellLink href={`${admin}${item.path}`} className="ml-auto inline-flex items-center gap-1 self-center text-sm font-medium text-primary underline-offset-4 hover:underline any-pointer-coarse:min-h-11">{WHERE[item.source]}<ArrowUpRight className="size-4" aria-hidden="true" /></ShellLink> : null}
        </SheetFooter> : null}
      </SheetContent>
    </Sheet>
  );
}
