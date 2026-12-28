/**
 * Plan's one to-do list (docs/story-screen.md#plan).
 *
 * A Story's outstanding work is kept in three places because other desks need
 * it there: tasks, media assignments (the Media desk) and appointments (the
 * Calendar). A reporter should never have to know that, so they are read here
 * as one list of the same kind of row. Nothing is copied: each item points at
 * its own record, and checking it off changes that record.
 */
import { setTaskCompletionState, type EditorialTask } from "../editorial/editorial-model";
import { siteDay } from "../home/newsroom-model";
import { APPOINTMENT_KIND_LABELS, MEDIA_TYPE_LABELS, labelFor } from "../workspace/reporting-model";
import { appointmentTiming } from "../workspace/schedule-model";
import { dueText, isOverdue } from "../workspace/workspace-model";
import type { StoryAppointment, StoryMediaAssignment, StoryWorkspace } from "../workspace/workspace-types";

type Shared = {
  key: string;
  title: string;
  done: boolean;
  /** "Photo", "Interview"; an ordinary to-do has none. */
  label: string | null;
  people: string[];
  /** "Due Wed", "Tue, Oct 27 · 10:15 AM"; empty when nobody has set a date. */
  when: string;
  late: boolean;
  /** The newsroom day it sorts by, or null for no date. */
  day: string | null;
};
export type TodoItem = Shared & (
  | { kind: "task"; record: EditorialTask }
  | { kind: "media"; record: StoryMediaAssignment }
  | { kind: "appointment"; record: StoryAppointment }
);

type TodoData = Pick<StoryWorkspace, "tasks" | "mediaAssignments" | "appointments">;

export const mediaDone = (assignment: Pick<StoryMediaAssignment, "status">) => assignment.status === "done" || assignment.status === "selected";

function taskItem(task: EditorialTask, timezone: string, now: Date): TodoItem {
  const done = task.state === "completed";
  return {
    kind: "task", record: task, key: `task:${task.id}`, title: task.title, done, label: null,
    people: task.assignee?.name ? [task.assignee.name] : [],
    when: done ? "" : dueText(task.dueAt, timezone, now), late: !done && isOverdue(task.dueAt, timezone, now),
    day: task.dueAt ? siteDay(task.dueAt, timezone) : null
  };
}

function mediaItem(assignment: StoryMediaAssignment, timezone: string, now: Date): TodoItem {
  const done = mediaDone(assignment);
  return {
    kind: "media", record: assignment, key: `media:${assignment.id}`, title: assignment.title, done, label: labelFor(MEDIA_TYPE_LABELS, assignment.type),
    people: assignment.assignee?.name ? [assignment.assignee.name] : [],
    when: done ? "" : dueText(assignment.dueAt, timezone, now), late: !done && isOverdue(assignment.dueAt, timezone, now),
    day: assignment.dueAt ? siteDay(assignment.dueAt, timezone) : null
  };
}

function appointmentItem(appointment: StoryAppointment, timezone: string): TodoItem {
  const done = appointment.status === "completed";
  const timing = appointmentTiming(appointment, timezone);
  return {
    kind: "appointment", record: appointment, key: `appointment:${appointment.id}`, title: appointment.title, done, label: labelFor(APPOINTMENT_KIND_LABELS, appointment.kind),
    people: appointment.assignees.map((person) => person.name),
    when: done ? "" : timing.exact ? `${timing.primary} · ${timing.secondary}` : timing.primary,
    // An interview whose time has passed isn't overdue: it may well have happened.
    late: false,
    day: appointment.startAt ? siteDay(appointment.startAt, timezone) : appointment.windowStart
  };
}

/** The Story's to-dos: open ones soonest first (undated last, in the order they were added), then the finished ones. */
export function storyTodos(data: TodoData, timezone: string, now = new Date()): { open: TodoItem[]; done: TodoItem[] } {
  const items = [
    ...[...data.tasks].sort((a, b) => a.order - b.order).map((task) => taskItem(task, timezone, now)),
    ...[...data.mediaAssignments].sort((a, b) => a.order - b.order).map((assignment) => mediaItem(assignment, timezone, now)),
    // A cancelled appointment is neither to do nor done.
    ...data.appointments.filter((appointment) => appointment.status !== "cancelled").map((appointment) => appointmentItem(appointment, timezone))
  ];
  const open = items.filter((item) => !item.done).sort((a, b) => (a.day ?? "9999-99-99").localeCompare(b.day ?? "9999-99-99"));
  return { open, done: items.filter((item) => item.done) };
}

/** The workspace with one item checked off or reopened, before the server answers. */
export function withTodoDone<T extends TodoData>(data: T, item: TodoItem, done: boolean): T {
  if (item.kind === "task") return { ...data, tasks: data.tasks.map((task) => (String(task.id) === String(item.record.id) ? setTaskCompletionState(task, done ? "completed" : "open") : task)) };
  if (item.kind === "media") return { ...data, mediaAssignments: data.mediaAssignments.map((assignment) => (assignment.id === item.record.id ? { ...assignment, status: done ? "done" : "in-progress" } : assignment)) };
  return { ...data, appointments: data.appointments.map((appointment) => (appointment.id === item.record.id ? { ...appointment, status: done ? "completed" : "planned" } : appointment)) };
}
