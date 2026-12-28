import { useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarPlus, Check, ChevronRight, Circle, Pencil, Plus } from "lucide-react";
import { InlineForm } from "@byline/newsroom-ui/components/inline-form";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@byline/newsroom-ui/ui/collapsible";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@byline/newsroom-ui/ui/input-group";
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@byline/newsroom-ui/ui/item";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@byline/newsroom-ui/ui/select";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import type { ContributorEntry, EditorialTask } from "../editorial/editorial-model";
import { AssigneePicker, DatePicker, valueSelectTriggerClass } from "../editorial/pickers";
import { AppointmentDialog } from "../workspace/AppointmentDialog";
import { MediaDialog } from "../workspace/MediaDialog";
import { TaskDialog } from "../workspace/TasksSection";
import { useDialogTarget } from "../workspace/dialog-target";
import { emptyMediaForm, mediaFormToInput } from "../workspace/media-form";
import { MEDIA_TYPE_LABELS } from "../workspace/reporting-model";
import { appendNewTasks, applyMedia, applyReporting, applyTask } from "../workspace/workspace-cache";
import { useWorkspace, useWorkspaceCache } from "../workspace/workspace-context";
import { workspaceError } from "../workspace/workspace-errors";
import { peopleOptions } from "../workspace/workspace-model";
import { MEDIA_ASSIGNMENT_TYPES, type MediaAssignmentType, type StoryAppointment, type StoryMediaAssignment } from "../workspace/workspace-types";
import { storyTodos, withTodoDone, type TodoItem } from "./todo-model";

const ADD_BOX = "[data-todo-add] input";

/**
 * To-do: everything this Story still needs, as one list with one add box.
 * A photo to take, an interview to hold and a number to confirm are the same
 * kind of row; where each is stored is Byline's business (`todo-model.ts`).
 */
export function StoryTodo() {
  const { storyId, client, editorial, data, timezone, now, caps, currentUserId, announce } = useWorkspace();
  const cache = useWorkspaceCache();
  const taskDialog = useDialogTarget<EditorialTask>(ADD_BOX);
  const mediaDialog = useDialogTarget<StoryMediaAssignment>(ADD_BOX);
  const appointmentDialog = useDialogTarget<StoryAppointment>("[data-todo-schedule]");
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const { open, done } = storyTodos(data, timezone, now);

  /** Saves one item's state on its own record and folds the answer into the workspace. */
  async function save(item: TodoItem, next: boolean, restore = false) {
    if (item.kind === "task") {
      const task = await editorial.updateTask(item.record.id, { state: next ? "completed" : "open" });
      cache.write((current) => applyTask(current, task));
    } else if (item.kind === "media") {
      const status = restore ? item.record.status : next ? "done" : "in-progress";
      const response = await client.saveMediaAssignment(storyId, { status, ...(restore ? {} : { expectedUpdatedAt: item.record.updatedAt }) }, item.record.id);
      cache.write((current) => applyMedia(current, response));
    } else {
      const status = restore ? item.record.status : next ? "completed" : "planned";
      const response = await client.saveAppointment(storyId, { status, ...(restore ? {} : { expectedUpdatedAt: item.record.updatedAt }) }, item.record.id);
      cache.write((current) => applyReporting(current, response));
    }
  }

  const toggle = useMutation({
    mutationFn: ({ item, next }: { item: TodoItem; next: boolean }) => save(item, next),
    onMutate: async ({ item, next }) => {
      setBusy((current) => new Set(current).add(item.key));
      await cache.cancel();
      cache.write((current) => (current ? withTodoDone(current, item, next) : current));
    },
    onSuccess: (_saved, { item, next }) => {
      const message = next ? `Checked off ${item.title}.` : `Reopened ${item.title}.`;
      announce(message);
      toast.success(message, {
        action: {
          label: "Undo",
          onClick: () => void save(item, !next, true)
            .then(() => { announce(`Restored ${item.title}.`); void cache.invalidate(); })
            .catch((failure) => toast.error(workspaceError(failure, "That couldn't be undone. Try again.").message))
        }
      });
    },
    onError: (failure, { item, next }) => {
      cache.write((current) => (current ? withTodoDone(current, item, !next) : current));
      const message = workspaceError(failure, "That couldn't be saved. Try again.").message;
      announce(message);
      toast.error(message);
    },
    onSettled: (_saved, _failure, { item }) => {
      setBusy((current) => { const next = new Set(current); next.delete(item.key); return next; });
      void cache.invalidate();
    }
  });

  const canCheck = (item: TodoItem) =>
    item.kind === "task" ? true
      : item.kind === "media" ? caps.manageMedia || item.record.assigneeId === currentUserId
        : caps.manageReporting || item.record.assigneeIds.includes(currentUserId);
  const canOpen = (item: TodoItem) => (item.kind === "task" ? caps.addTask : true);
  const edit = (item: TodoItem, element: HTMLElement) => {
    if (item.kind === "task") taskDialog.openWith(item.record, element);
    else if (item.kind === "media") mediaDialog.openWith(item.record, element);
    else appointmentDialog.openWith(item.record, element);
  };
  const row = (item: TodoItem) => (
    <TodoRow key={item.key} item={item} busy={busy.has(item.key)} onToggle={canCheck(item) ? (next) => toggle.mutate({ item, next }) : undefined} onEdit={canOpen(item) ? (element) => edit(item, element) : undefined} />
  );

  return (
    <div className="flex min-w-0 flex-col gap-2" data-story-todo="">
      {caps.addTask ? <TodoComposer /> : null}
      {open.length
        ? <ItemGroup className="gap-0 has-data-[size=xs]:gap-0" aria-label="To do">{open.map(row)}</ItemGroup>
        : <p className="py-2 text-sm text-muted-foreground">{done.length ? "All done." : "Nothing to do yet."}</p>}
      <div className="flex flex-wrap items-start justify-between gap-x-2">
        {done.length ? (
          <Collapsible className="min-w-0 flex-1">
            <CollapsibleTrigger render={<Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" />}>
              <ChevronRight data-icon="inline-start" aria-hidden="true" className="transition-transform in-data-panel-open:rotate-90" />{done.length} done
            </CollapsibleTrigger>
            <CollapsibleContent><ItemGroup className="gap-0 has-data-[size=xs]:gap-0" aria-label="Done">{done.map(row)}</ItemGroup></CollapsibleContent>
          </Collapsible>
        ) : null}
        {caps.addAppointment ? <Button type="button" variant="ghost" size="sm" className="-ml-2 text-muted-foreground" data-todo-schedule="" onClick={(event) => appointmentDialog.openWith(null, event.currentTarget)}><CalendarPlus data-icon="inline-start" aria-hidden="true" />Schedule an interview</Button> : null}
      </div>
      <TaskDialog key={`task-${taskDialog.session}`} open={taskDialog.open} task={taskDialog.target} wording="todo" onClose={taskDialog.close} finalFocus={taskDialog.finalFocus} />
      <MediaDialog key={`media-${mediaDialog.session}`} open={mediaDialog.open} assignment={mediaDialog.target} onClose={mediaDialog.close} finalFocus={mediaDialog.finalFocus} />
      <AppointmentDialog key={`appointment-${appointmentDialog.session}`} open={appointmentDialog.open} appointment={appointmentDialog.target} onClose={appointmentDialog.close} finalFocus={appointmentDialog.finalFocus} />
    </div>
  );
}

/** One to-do, whatever it is: a checkbox, what it is, and one line of who and when. */
function TodoRow({ item, busy, onToggle, onEdit }: { item: TodoItem; busy: boolean; onToggle?: (done: boolean) => void; onEdit?: (element: HTMLElement) => void }) {
  const title = item.done ? "text-muted-foreground line-through" : undefined;
  const facts = [item.label, item.people.join(", ")].filter(Boolean);
  return (
    <Item size="xs" role="listitem" className={`relative flex-nowrap items-start rounded-none border-0 border-b border-b-border/60 px-0 py-2.5 last:border-b-0 ${onEdit ? "hover:bg-muted/50" : ""}`} data-todo={item.key}>
      <ItemMedia className="relative z-10 translate-y-0.5 self-start">
        {onToggle
          ? <Checkbox aria-label={`${item.done ? "Reopen" : "Check off"} ${item.title}`} checked={item.done} aria-disabled={busy || undefined} onCheckedChange={(checked) => { if (!busy) onToggle(checked === true); }} />
          : item.done ? <Check aria-label="Done" className="size-4 text-muted-foreground" /> : <Circle aria-label="Open" className="size-4 text-muted-foreground" />}
      </ItemMedia>
      <ItemContent className="min-w-0 @min-[520px]/plan-card:flex-row @min-[520px]/plan-card:flex-wrap @min-[520px]/plan-card:items-baseline @min-[520px]/plan-card:justify-between @min-[520px]/plan-card:gap-x-4">
        <ItemTitle className="line-clamp-none min-w-0 font-normal [overflow-wrap:anywhere]">
          {onEdit
            ? <button type="button" className={`rounded-sm text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset ${title ?? ""}`} aria-label={`Edit ${item.title}`} onClick={(event) => onEdit(event.currentTarget)}>{item.title}</button>
            : <span className={title}>{item.title}</span>}
        </ItemTitle>
        {facts.length || item.when ? (
          <ItemDescription className="line-clamp-none">
            {facts.join(" · ")}{facts.length && item.when ? " · " : ""}{item.when ? <span className={item.late ? "font-medium text-warning" : undefined}>{item.when}</span> : null}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {onEdit ? <Pencil aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" /> : null}
    </Item>
  );
}

const NO_MEDIA = "none";
const NEEDS = [{ value: NO_MEDIA, label: "No media" }, ...MEDIA_ASSIGNMENT_TYPES.map((value) => ({ value, label: value === "other" ? "Other media" : MEDIA_TYPE_LABELS[value] }))];

/**
 * The one add box. Type and press Enter; who, when and "needs a photo" appear
 * once there is something to add. Asking for media files the to-do on the
 * Media desk too, so a photographer finds it there.
 */
function TodoComposer() {
  const { storyId, client, editorial, data, timezone, caps, currentUserId, announce } = useWorkspace();
  const cache = useWorkspaceCache();
  const input = useRef<HTMLInputElement | null>(null);
  const [title, setTitle] = useState("");
  const [assignee, setAssignee] = useState<ContributorEntry | null>(null);
  const [due, setDue] = useState<string | null>(null);
  const [needs, setNeeds] = useState<string>(NO_MEDIA);
  const people = peopleOptions(data.people);
  const clear = () => { setTitle(""); setAssignee(null); setDue(null); setNeeds(NO_MEDIA); };

  const add = useMutation({
    mutationFn: async () => {
      // Only editors hand work to someone else; anyone else's to-do is their own.
      const assigneeId = Number(assignee?.id) || (caps.assign ? 0 : currentUserId);
      if (needs === NO_MEDIA) {
        const response = await editorial.createTask({ title: title.trim(), storyId, assigneeId: assigneeId || null, dueAt: due, priority: "normal" });
        cache.write((current) => appendNewTasks(current, response.tasks));
      } else {
        const form = { ...emptyMediaForm(assigneeId), title: title.trim(), type: needs as MediaAssignmentType, status: assigneeId ? "assigned" as const : "needed" as const, dueDay: due ?? "" };
        const response = await client.saveMediaAssignment(storyId, mediaFormToInput(form, undefined, { manage: true, assign: caps.assignMedia }, timezone));
        cache.write((current) => applyMedia(current, response));
      }
    },
    onSuccess: () => { announce(`Added ${title.trim()}.`); clear(); requestAnimationFrame(() => input.current?.focus()); },
    onError: (failure) => toast.error(workspaceError(failure, "That couldn't be added. Try again.").message),
    onSettled: () => { void cache.invalidate(); }
  });
  const submit = () => { if (title.trim() && !add.isPending) add.mutate(); };
  const writing = Boolean(title);

  return (
    <InlineForm label="Add a to-do" onSubmit={submit} onCancel={writing ? clear : undefined} data-todo-add="">
      <InputGroup>
        {writing ? null : <InputGroupAddon><Plus aria-hidden="true" /></InputGroupAddon>}
        <InputGroupInput ref={input} value={title} maxLength={160} placeholder="Add a to-do" aria-label="New to-do" readOnly={add.isPending} onChange={(event) => setTitle(event.target.value)} />
        {writing ? (
          <InputGroupAddon align="block-end" className="flex-wrap gap-x-3 gap-y-1 border-t pt-2">
            {caps.assign ? <AssigneePicker people={people} value={assignee} appearance="value" label="Assigned to" placeholder="Assign" onChange={setAssignee} /> : null}
            <DatePicker appearance="value" dateOnly label="Due date" value={due} timezone={timezone} placeholder="Due date" onChange={setDue} />
            {caps.manageMedia ? (
              <Select items={NEEDS} value={needs} onValueChange={(value) => { if (value) setNeeds(value); }}>
                <SelectTrigger aria-label="Needs media" className={valueSelectTriggerClass}><SelectValue /></SelectTrigger>
                <SelectContent align="start" alignItemWithTrigger={false}>{NEEDS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
              </Select>
            ) : null}
            <Button type="button" size="xs" className="ml-auto" disabled={!title.trim() || add.isPending} onClick={submit}>{add.isPending ? <Spinner data-icon="inline-start" /> : null}Add</Button>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
    </InlineForm>
  );
}
