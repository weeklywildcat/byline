import { addDays, localDay } from "../domain/dates";

/**
 * Assignments (docs/newsroom-coordination.md#assignments): one list over every
 * piece of assigned newsroom work, read from the records that own it. This
 * file is pure and shared by the server, the screen and the tests: it never
 * stores anything and never decides access.
 *
 * Each record keeps its own status vocabulary (`statusLabel`); `state` is the
 * shared reading used only to filter, group and order.
 */

export const ASSIGNMENT_KINDS = ["story", "task", "reporting", "media", "review", "distribution"] as const;
export type AssignmentKind = (typeof ASSIGNMENT_KINDS)[number];
export const KIND_LABELS: Record<AssignmentKind, string> = {
  story: "Stories",
  task: "Tasks",
  reporting: "Reporting",
  media: "Media",
  review: "Reviews",
  distribution: "Distribution"
};

/** Which record a row comes from. `reporting` has two: Story appointments and shared Collection interviews. */
export const ASSIGNMENT_SOURCES = ["story", "task", "appointment", "interview", "production", "review", "distribution"] as const;
export type AssignmentSource = (typeof ASSIGNMENT_SOURCES)[number];
export const SOURCE_KIND: Record<AssignmentSource, AssignmentKind> = {
  story: "story",
  task: "task",
  appointment: "reporting",
  interview: "reporting",
  production: "media",
  review: "review",
  distribution: "distribution"
};

export const ASSIGNMENT_STATES = ["todo", "in-progress", "blocked", "awaiting-review", "done", "cancelled"] as const;
export type AssignmentState = (typeof ASSIGNMENT_STATES)[number];
export const STATE_LABELS: Record<AssignmentState, string> = {
  todo: "To do",
  "in-progress": "In progress",
  blocked: "Blocked",
  "awaiting-review": "Awaiting review",
  done: "Done",
  cancelled: "Cancelled"
};
export const isOpenState = (state: AssignmentState) => state !== "done" && state !== "cancelled";

export type AssignmentPerson = { id: number; name: string; avatarUrl: string | null };
export type AssignmentRef = { id: number; name: string };

/** What the reader may try from the list. The server still decides each action. */
export type AssignmentCan = { complete: boolean; reopen: boolean; assign: boolean; acknowledge: boolean; block: boolean };
export const NO_ACTIONS: AssignmentCan = { complete: false, reopen: false, assign: false, acknowledge: false, block: false };

export type Assignment = {
  /** Stable across reloads: `<source>-<record id>`. */
  id: string;
  source: AssignmentSource;
  kind: AssignmentKind;
  recordId: number;
  title: string;
  /** "Task", "Photo", "Interview", "Writing", "Copy Desk review", "Instagram". */
  typeLabel: string;
  /** The record's own status, in its own words. */
  statusLabel: string;
  state: AssignmentState;
  assignees: AssignmentPerson[];
  /** Assignees who acknowledged; null when this record has no acknowledgment. */
  acknowledgedIds: number[] | null;
  blockedReason: string | null;
  /** A calendar day (`YYYY-MM-DD`) or a UTC instant. */
  due: string | null;
  priority: "low" | "normal" | "high" | "urgent" | null;
  story: AssignmentRef | null;
  projects: AssignmentRef[];
  section: AssignmentRef | null;
  /** Where the work is done, below the admin route. */
  path: string;
  /** Scheduling needed: an appointment or interview with no exact time yet. */
  unscheduled: boolean;
  updatedAt: string | null;
  completedAt: string | null;
  can: AssignmentCan;
};

export type AssignmentsPayload = {
  generatedAt: string;
  timezone: string;
  viewer: { id: number; name: string; editor: boolean };
  assignments: Assignment[];
  /** Everyone who can be assigned work (enabled accounts), for pickers and the person filter. */
  people: AssignmentPerson[];
  projects: AssignmentRef[];
  sections: AssignmentRef[];
  /** Completed work is listed for this many days. */
  completedDays: number;
  /** Sources that could not be read; the rest of the list still stands. */
  errors: string[];
};

/* ------------------------------------------------------------- the clock */

export type Clock = { now: Date; timeZone: string };

/** The newsroom day an assignment is due, or null. A date-only value is already a day. */
export function dueDay(due: string | null, timeZone: string): string | null {
  if (!due) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return due;
  const at = Date.parse(due);
  return Number.isFinite(at) ? localDay(new Date(at), timeZone) : null;
}

export function isOverdue(item: Pick<Assignment, "due" | "state">, clock: Clock): boolean {
  if (!isOpenState(item.state) || item.state === "awaiting-review") return false;
  const day = dueDay(item.due, clock.timeZone);
  return day !== null && day < localDay(clock.now, clock.timeZone);
}

/** Due from today through the next six days (a rolling week, as Workload counts it). */
export function isDueThisWeek(item: Pick<Assignment, "due" | "state">, clock: Clock): boolean {
  if (!isOpenState(item.state)) return false;
  const day = dueDay(item.due, clock.timeZone);
  const today = localDay(clock.now, clock.timeZone);
  return day !== null && day >= today && day < addDays(today, 7);
}

export const isMine = (item: Pick<Assignment, "assignees">, viewerId: number) => item.assignees.some((person) => person.id === viewerId);
export const isUnassigned = (item: Pick<Assignment, "assignees" | "state">) => isOpenState(item.state) && item.assignees.length === 0;

/** An assignee who has not acknowledged open work that asks for acknowledgment. */
export function awaitingAcknowledgment(item: Pick<Assignment, "acknowledgedIds" | "assignees" | "state">, viewerId: number): boolean {
  return item.acknowledgedIds !== null && isOpenState(item.state) && isMine(item, viewerId) && !item.acknowledgedIds.includes(viewerId);
}

/* ------------------------------------------------------------- the views */

export const ASSIGNMENT_VIEWS = ["mine", "all", "unassigned", "overdue", "week", "blocked", "review", "completed"] as const;
export type AssignmentView = (typeof ASSIGNMENT_VIEWS)[number];
export const VIEW_LABELS: Record<AssignmentView, { label: string; empty: string }> = {
  mine: { label: "My assignments", empty: "Nothing is assigned to you right now." },
  all: { label: "All", empty: "No open assignments." },
  unassigned: { label: "Unassigned", empty: "Everything open has someone on it." },
  overdue: { label: "Overdue", empty: "Nothing is overdue." },
  week: { label: "Due this week", empty: "Nothing is due in the next seven days." },
  blocked: { label: "Blocked", empty: "Nothing is blocked." },
  review: { label: "Awaiting review", empty: "Nothing is waiting for a review or a decision." },
  completed: { label: "Completed", empty: "Nothing was completed recently." }
};
export const isAssignmentView = (value: unknown): value is AssignmentView => typeof value === "string" && (ASSIGNMENT_VIEWS as readonly string[]).includes(value);

export function inView(item: Assignment, view: AssignmentView, viewerId: number, clock: Clock): boolean {
  switch (view) {
    case "mine": return isOpenState(item.state) && isMine(item, viewerId);
    case "all": return isOpenState(item.state);
    case "unassigned": return isUnassigned(item);
    case "overdue": return isOverdue(item, clock);
    case "week": return isDueThisWeek(item, clock);
    case "blocked": return item.state === "blocked";
    case "review": return item.state === "awaiting-review";
    case "completed": return item.state === "done";
  }
}

/* ------------------------------------------------------------ filtering */

export type AssignmentFilters = { person: number | null; kind: AssignmentKind | null; project: number | null; section: number | null; q: string };
export const EMPTY_FILTERS: AssignmentFilters = { person: null, kind: null, project: null, section: null, q: "" };

export function matchesFilters(item: Assignment, filters: AssignmentFilters): boolean {
  if (filters.person !== null && !item.assignees.some((person) => person.id === filters.person)) return false;
  if (filters.kind !== null && item.kind !== filters.kind) return false;
  if (filters.project !== null && !item.projects.some((project) => project.id === filters.project)) return false;
  if (filters.section !== null && item.section?.id !== filters.section) return false;
  const q = filters.q.trim().toLowerCase();
  if (q) {
    const haystack = [item.title, item.typeLabel, item.statusLabel, item.story?.name, item.section?.name, item.blockedReason, ...item.projects.map((project) => project.name), ...item.assignees.map((person) => person.name)]
      .filter(Boolean).join(" ").toLowerCase();
    if (!q.split(/\s+/).every((word) => haystack.includes(word))) return false;
  }
  return true;
}

/* -------------------------------------------------------------- ordering */

const PRIORITY_RANK = { urgent: 0, high: 1, normal: 2, low: 3 } as const;
const STATE_RANK: Record<AssignmentState, number> = { blocked: 0, "in-progress": 1, todo: 2, "awaiting-review": 3, done: 4, cancelled: 5 };

/**
 * Overdue first, then by due day (undated last), urgent before low, then
 * blocked and started work before untouched, then title. Completed work is
 * newest first. Deterministic: the id breaks ties.
 */
export function compareAssignments(a: Assignment, b: Assignment, clock: Clock): number {
  if (!isOpenState(a.state) || !isOpenState(b.state)) {
    if (isOpenState(a.state) !== isOpenState(b.state)) return isOpenState(a.state) ? -1 : 1;
    return (b.completedAt ?? b.updatedAt ?? "").localeCompare(a.completedAt ?? a.updatedAt ?? "") || a.id.localeCompare(b.id);
  }
  const overdue = Number(isOverdue(b, clock)) - Number(isOverdue(a, clock));
  if (overdue) return overdue;
  const dayA = dueDay(a.due, clock.timeZone) ?? "9999-99-99";
  const dayB = dueDay(b.due, clock.timeZone) ?? "9999-99-99";
  return dayA.localeCompare(dayB)
    || PRIORITY_RANK[a.priority ?? "normal"] - PRIORITY_RANK[b.priority ?? "normal"]
    || STATE_RANK[a.state] - STATE_RANK[b.state]
    || (a.due ?? "").localeCompare(b.due ?? "")
    || a.title.localeCompare(b.title)
    || a.id.localeCompare(b.id);
}

/* -------------------------------------------------------------- grouping */

export const ASSIGNMENT_GROUPINGS = ["due", "person", "project", "section", "kind", "none"] as const;
export type AssignmentGrouping = (typeof ASSIGNMENT_GROUPINGS)[number];
export const GROUPING_LABELS: Record<AssignmentGrouping, string> = { due: "Due date", person: "Person", project: "Project", section: "Section", kind: "Type", none: "No grouping" };
export const isGrouping = (value: unknown): value is AssignmentGrouping => typeof value === "string" && (ASSIGNMENT_GROUPINGS as readonly string[]).includes(value);

export type AssignmentGroup = { key: string; label: string; items: Assignment[] };

const DUE_BUCKETS = [
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Today" },
  { key: "tomorrow", label: "Tomorrow" },
  { key: "week", label: "This week" },
  { key: "later", label: "Later" },
  { key: "undated", label: "No date" },
  { key: "closed", label: "Completed" }
] as const;

function dueBucket(item: Assignment, clock: Clock): (typeof DUE_BUCKETS)[number]["key"] {
  if (!isOpenState(item.state)) return "closed";
  if (isOverdue(item, clock)) return "overdue";
  const day = dueDay(item.due, clock.timeZone);
  if (day === null) return "undated";
  const today = localDay(clock.now, clock.timeZone);
  if (day <= today) return "today";
  if (day === addDays(today, 1)) return "tomorrow";
  if (day < addDays(today, 7)) return "week";
  return "later";
}

/**
 * Sorted groups for a grouping. An assignment with several assignees or
 * projects appears under each of them (it is one record, listed where each
 * person or project looks for it); "No one" and "No project" come last.
 */
export function groupAssignments(items: readonly Assignment[], grouping: AssignmentGrouping, clock: Clock): AssignmentGroup[] {
  const sorted = [...items].sort((a, b) => compareAssignments(a, b, clock));
  if (grouping === "none") return sorted.length ? [{ key: "all", label: "All", items: sorted }] : [];
  const groups = new Map<string, AssignmentGroup>();
  const add = (key: string, label: string, item: Assignment) => {
    const group = groups.get(key) ?? { key, label, items: [] };
    group.items.push(item);
    groups.set(key, group);
  };
  for (const item of sorted) {
    if (grouping === "due") {
      const bucket = DUE_BUCKETS.find((entry) => entry.key === dueBucket(item, clock))!;
      add(bucket.key, bucket.label, item);
    } else if (grouping === "kind") add(item.kind, KIND_LABELS[item.kind], item);
    else if (grouping === "section") add(item.section ? `s${item.section.id}` : "~none", item.section?.name ?? "No section", item);
    else if (grouping === "project") {
      if (!item.projects.length) add("~none", "No project", item);
      for (const project of item.projects) add(`p${project.id}`, project.name, item);
    } else {
      if (!item.assignees.length) add("~none", "No one", item);
      for (const person of item.assignees) add(`u${person.id}`, person.name, item);
    }
  }
  const order = (group: AssignmentGroup) => {
    if (grouping === "due") return DUE_BUCKETS.findIndex((entry) => entry.key === group.key);
    if (grouping === "kind") return ASSIGNMENT_KINDS.indexOf(group.key as AssignmentKind);
    return 0;
  };
  return [...groups.values()].sort((a, b) => order(a) - order(b) || Number(a.key.startsWith("~")) - Number(b.key.startsWith("~")) || a.label.localeCompare(b.label));
}

/* ----------------------------------------------------------- next action */

/** The one thing the reader should do next, in a few words, or null. */
export function nextAction(item: Assignment, viewerId: number, clock: Clock): string | null {
  if (!isOpenState(item.state)) return null;
  const mine = isMine(item, viewerId);
  if (item.state === "blocked") return mine ? "Unblock or tell your editor" : "Help unblock";
  if (!item.assignees.length) return "Assign someone";
  if (awaitingAcknowledgment(item, viewerId)) return "Acknowledge";
  if (item.unscheduled && mine) return "Schedule it";
  if (item.state === "awaiting-review") return mine ? null : item.source === "production" ? "Choose photos" : item.source === "distribution" ? "Approve" : "Review";
  if (item.source === "review") return mine ? "Review" : null;
  if (isOverdue(item, clock)) return mine ? "Finish or ask for more time" : "Check in";
  return null;
}

/** Counts for every view, after filters, in one pass. */
export function viewCounts(items: readonly Assignment[], filters: AssignmentFilters, viewerId: number, clock: Clock): Record<AssignmentView, number> {
  const counts = Object.fromEntries(ASSIGNMENT_VIEWS.map((view) => [view, 0])) as Record<AssignmentView, number>;
  for (const item of items) {
    if (!matchesFilters(item, filters)) continue;
    for (const view of ASSIGNMENT_VIEWS) if (inView(item, view, viewerId, clock)) counts[view] += 1;
  }
  return counts;
}

/** The rows for one view and set of filters, ordered. */
export function selectAssignments(items: readonly Assignment[], view: AssignmentView, filters: AssignmentFilters, viewerId: number, clock: Clock): Assignment[] {
  return items.filter((item) => inView(item, view, viewerId, clock) && matchesFilters(item, filters)).sort((a, b) => compareAssignments(a, b, clock));
}

/* --------------------------------------------------------------- actions */

export const ASSIGNMENT_ACTIONS = ["complete", "reopen", "acknowledge", "unacknowledge", "block", "unblock", "assign"] as const;
export type AssignmentAction = (typeof ASSIGNMENT_ACTIONS)[number];
export const isAssignmentAction = (value: unknown): value is AssignmentAction => typeof value === "string" && (ASSIGNMENT_ACTIONS as readonly string[]).includes(value);

export type AssignmentActionInput = { action: AssignmentAction; ids: string[]; assigneeId?: number | null; reason?: string };
export type AssignmentActionResult = { id: string; ok: boolean; error?: string; assignment?: Assignment | null };

/** `task-12` → { source: "task", recordId: 12 }, or null for anything else. */
export function parseAssignmentId(id: unknown): { source: AssignmentSource; recordId: number } | null {
  if (typeof id !== "string") return null;
  const match = /^([a-z]+)-(\d{1,12})$/.exec(id);
  if (!match || !(ASSIGNMENT_SOURCES as readonly string[]).includes(match[1]!)) return null;
  const recordId = Number(match[2]);
  return Number.isSafeInteger(recordId) && recordId > 0 ? { source: match[1] as AssignmentSource, recordId } : null;
}

/** Which actions a list offers for the selected rows: those every selected row allows. */
export function sharedActions(items: readonly Assignment[]): AssignmentCan {
  if (!items.length) return NO_ACTIONS;
  const every = (key: keyof AssignmentCan) => items.every((item) => item.can[key]);
  return { complete: every("complete"), reopen: every("reopen"), assign: every("assign"), acknowledge: every("acknowledge"), block: every("block") };
}
