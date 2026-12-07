import { useState } from "react";
import { Plus } from "lucide-react";
import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@byline/newsroom-ui/ui/dialog";
import { Field, FieldError, FieldGroup, FieldLabel } from "@byline/newsroom-ui/ui/field";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { DatePicker } from "../editorial/pickers";
import { siteDay } from "../home/newsroom-model";
import { formatDay } from "../workspace/schedule-model";
import { ActionMenu } from "./collection-ui";
import { milestoneState, type CollectionDetail, type ProjectMilestone } from "./collection-model";
import type { CollectionActions } from "./collection-query";

/**
 * A Project's dated checkpoints. Anyone on the Project ticks one off; Byline
 * records who reached it and when. Days are calendar days, never instants.
 */
export function ProjectMilestones({
  detail,
  actions,
  timezone,
  editable,
  now = new Date(),
}: {
  detail: CollectionDetail;
  actions: CollectionActions;
  timezone: string;
  editable: boolean;
  now?: Date;
}) {
  const [editing, setEditing] = useState<ProjectMilestone | "new" | null>(null);
  const milestones = detail.milestones ?? [];
  const today = siteDay(now, timezone);
  const reached = milestones.filter((m) => m.done).length;
  const busy = actions.milestone.isPending;
  return (
    <section aria-labelledby="project-milestones">
      <header className="mb-3 flex items-center justify-between gap-3">
        <h2 id="project-milestones" className="text-base font-semibold">
          Milestones
          {milestones.length ? <span className="ml-2 text-sm font-normal text-muted-foreground">{reached} of {milestones.length} reached</span> : null}
        </h2>
        {editable ? (
          <Button variant="outline" size="sm" onClick={() => setEditing("new")}>
            <Plus data-icon="inline-start" />
            Add milestone
          </Button>
        ) : null}
      </header>
      {milestones.length ? (
        <ItemGroup className="gap-0" data-project-milestones="">
          {milestones.map((m) => {
            const state = milestoneState(m, today);
            const id = `milestone-${m.id}`;
            return (
              <Item key={m.id} size="sm" className="gap-3" data-milestone-state={state}>
                <Checkbox
                  id={id}
                  checked={m.done}
                  disabled={!editable || busy}
                  className="pointer-coarse:size-5"
                  onCheckedChange={(done) => actions.milestone.mutate({ milestoneId: m.id, done: done === true })}
                />
                <ItemContent>
                  <ItemTitle className={m.done ? "text-muted-foreground line-through" : undefined}>
                    <label htmlFor={id} className="cursor-pointer">{m.label}</label>
                  </ItemTitle>
                  <ItemDescription>
                    {m.done ? `Reached${m.doneBy ? ` by ${m.doneBy.name}` : ""}${m.doneAt ? ` · ${formatDay(siteDay(m.doneAt, timezone), false)}` : ""}` : formatDay(m.day)}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  {state === "overdue" ? <Badge variant="destructive">Overdue</Badge> : state === "today" ? <Badge variant="secondary">Today</Badge> : null}
                  {editable ? (
                    <ActionMenu
                      label={`Milestone actions: ${m.label}`}
                      actions={[
                        { id: "edit", label: "Edit", run: () => setEditing(m) },
                        { id: "remove", label: "Remove", run: () => actions.milestone.mutate({ milestoneId: m.id, remove: true }), disabled: busy },
                      ]}
                    />
                  ) : null}
                </ItemActions>
              </Item>
            );
          })}
        </ItemGroup>
      ) : (
        <p className="text-sm text-muted-foreground">
          No milestones yet.{editable ? " Add the dates this Project has to hit: first draft, photo day, launch." : ""}
        </p>
      )}
      {editing ? (
        <MilestoneDialog
          key={editing === "new" ? "new" : editing.id}
          milestone={editing === "new" ? null : editing}
          timezone={timezone}
          pending={busy}
          onClose={() => setEditing(null)}
          onSave={(input) =>
            actions.milestone.mutate(
              { ...input, ...(editing === "new" ? {} : { milestoneId: editing.id }) },
              { onSuccess: () => setEditing(null) },
            )
          }
        />
      ) : null}
    </section>
  );
}

function MilestoneDialog({
  milestone,
  timezone,
  pending,
  onClose,
  onSave,
}: {
  milestone: ProjectMilestone | null;
  timezone: string;
  pending: boolean;
  onClose: () => void;
  onSave: (input: { label: string; day: string }) => void;
}) {
  const [label, setLabel] = useState(milestone?.label ?? "");
  const [day, setDay] = useState(milestone?.day ?? "");
  const [attempted, setAttempted] = useState(false);
  const missing = !label.trim() ? "Give the milestone a name." : !day ? "Choose its day." : null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            setAttempted(true);
            if (!missing) onSave({ label: label.trim(), day });
          }}
        >
          <DialogHeader>
            <DialogTitle>{milestone ? "Edit milestone" : "Add a milestone"}</DialogTitle>
            <DialogDescription>A dated checkpoint everyone on the Project can see and tick off.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field data-invalid={attempted && !label.trim() ? true : undefined}>
              <FieldLabel htmlFor="milestone-label">Milestone</FieldLabel>
              <Input id="milestone-label" value={label} maxLength={160} placeholder="First drafts due" onChange={(event) => setLabel(event.target.value)} />
            </Field>
            <Field data-invalid={attempted && !day ? true : undefined}>
              <FieldLabel htmlFor="milestone-day">Day</FieldLabel>
              <DatePicker id="milestone-day" label="Milestone day" dateOnly value={day || null} timezone={timezone} onChange={(value) => setDay(value ?? "")} placeholder="Choose a day" />
            </Field>
            {attempted && missing ? <FieldError>{missing}</FieldError> : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={pending}>{milestone ? "Save" : "Add milestone"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
