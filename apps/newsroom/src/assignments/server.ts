import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { sql } from "@payloadcms/db-postgres";
import { lifecyclePhase } from "@byline/newsroom-screens/story/lifecycle";
import { APIError, commitTransaction, initTransaction, killTransaction, type PayloadRequest, type Where } from "payload";
import { collectionCanManage, collectionScope, type CollectionScope } from "../access/collection-context";
import { scopeManages, storyScope, type StoryScope } from "../access/story-context";
import { atLeast, relationId, relationIds, sameId } from "../access/user";
import { addDays, localDay } from "../domain/dates";
import { APPOINTMENT_KIND_OPTIONS, APPOINTMENT_STATUS_OPTIONS, INTERVIEW_STATUS_OPTIONS, PRODUCTION_STATUS_OPTIONS, PRODUCTION_TYPE_OPTIONS } from "../domain/vocabulary";
import { DESTINATIONS, isDestinationKind } from "../distribution/destinations";
import { isDistributionState, stateLabel as distributionStateLabel } from "../distribution/model";
import { updateDistribution } from "../distribution/server";
import { readDistributionSettings } from "../distribution/settings";
import { runSteps, writerIds } from "../newsroom/attention";
import { loadPeople, userAvatar, type People, type ScreenContext } from "../newsroom/screen-models";
import type { Appointment, CollectionInterview, DistributionItem, ProductionAssignment, ReviewRun, Story, StoryPlan, Task } from "../payload-types";
import {
  isAssignmentAction,
  NO_ACTIONS,
  parseAssignmentId,
  SOURCE_KIND,
  type Assignment,
  type AssignmentActionInput,
  type AssignmentActionResult,
  type AssignmentPerson,
  type AssignmentRef,
  type AssignmentsPayload,
  type AssignmentSource,
  type AssignmentState
} from "./model";

/**
 * The Assignments read model (`GET /api/byline/assignments`) and its actions
 * (`POST /api/byline/assignments/actions`). See docs/newsroom-coordination.md.
 *
 * Every source is read as the signed-in account (`overrideAccess: false`):
 * a reporter's list is exactly the work Story Work, Collection and
 * Distribution access already lets them see. Private notes, contacts and
 * reporting material are never selected.
 *
 * Actions change the owning record through its own collection, as the
 * account, so its hooks (assignee rules, acknowledgment guard, activity,
 * notifications, reminders) run exactly as they do from the Story or
 * Collection. A bulk action is the same per-item operation in a loop, each
 * with its own result.
 */

export const COMPLETED_DAYS = 30;
const asUser = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0, pagination: false as const });
const num = (value: unknown) => Number(relationId(value));
const label = (options: ReadonlyArray<{ value: string; label: string }>, value: unknown, fallback: string) => options.find((option) => option.value === value)?.label ?? fallback;

type Facts = {
  ctx: ScreenContext;
  people: People;
  scope: StoryScope;
  collections: CollectionScope | null;
  storyTitles: Map<number, string>;
  storySections: Map<number, number | null>;
  storyProjects: Map<number, AssignmentRef[]>;
  sectionNames: Map<number, string>;
  projectNames: Map<number, string>;
  cutoff: string;
};

function person(people: People, id: unknown): AssignmentPerson | null {
  const user = people.users.get(String(relationId(id)));
  return user ? { id: Number(user.id), name: user.name, avatarUrl: userAvatar(people, user.id) } : null;
}

function persons(people: People, ids: unknown): AssignmentPerson[] {
  const seen = new Set<number>();
  return relationIds(ids).map((id) => person(people, id)).filter((entry): entry is AssignmentPerson => {
    if (!entry || seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
}

const ackIds = (value: unknown) => relationIds(value).map(Number).filter(Number.isSafeInteger);

function storyContext(facts: Facts, storyId: number | null) {
  if (storyId === null || !Number.isSafeInteger(storyId)) return { story: null, section: null, projects: [] as AssignmentRef[] };
  const section = facts.storySections.get(storyId) ?? null;
  return {
    story: { id: storyId, name: facts.storyTitles.get(storyId) ?? "Story" },
    section: section === null ? null : { id: section, name: facts.sectionNames.get(section) ?? "Section" },
    projects: facts.storyProjects.get(storyId) ?? []
  };
}

const viewerId = (facts: Facts) => Number(facts.ctx.user.id);
const assigned = (facts: Facts, ids: unknown) => relationIds(ids).some((id) => sameId(id, facts.ctx.user.id));

/* --------------------------------------------------------------- tasks */

function taskManages(facts: Facts, task: Task): boolean {
  const story = relationId(task.story);
  const collection = relationId(task.collection);
  if (story !== null && scopeManages(facts.scope, story)) return true;
  if (collection !== null && collectionCanManage(facts.collections, collection)) return true;
  return story === null && collection === null && (facts.scope.all || sameId(task.createdBy, facts.ctx.user.id));
}

function taskRow(facts: Facts, task: Task): Assignment {
  const storyId = relationId(task.story) === null ? null : num(task.story);
  const collectionId = relationId(task.collection) === null ? null : num(task.collection);
  const context = storyContext(facts, storyId);
  const projects = collectionId !== null && !context.projects.some((project) => project.id === collectionId)
    ? [{ id: collectionId, name: facts.projectNames.get(collectionId) ?? "Collection" }, ...context.projects]
    : context.projects;
  const done = task.state === "completed";
  const mine = assigned(facts, task.assignees);
  const manages = taskManages(facts, task);
  const state: AssignmentState = done ? "done" : task.blockedReason ? "blocked" : "todo";
  const path = storyId !== null ? `/collections/stories/${storyId}?view=plan&section=todo`
    : collectionId !== null ? `/collections?collection=${collectionId}&tab=tasks`
    : `/assignments?item=task-${task.id}`;
  return {
    id: `task-${task.id}`, source: "task", kind: "task", recordId: task.id,
    title: task.title, typeLabel: storyId === null && collectionId === null ? "Newsroom task" : "Task",
    statusLabel: done ? "Completed" : task.blockedReason ? "Blocked" : "Open", state,
    assignees: persons(facts.people, task.assignees), acknowledgedIds: ackIds(task.acknowledgedBy),
    blockedReason: task.blockedReason ?? null, due: task.due ?? null, priority: (task.priority ?? "normal") as Assignment["priority"],
    story: context.story, projects, section: context.section, path, unscheduled: false,
    updatedAt: task.updatedAt ?? null, completedAt: task.completedAt ?? (task.state === "completed" ? task.updatedAt ?? null : null),
    can: { complete: !done && (mine || manages), reopen: done && (mine || manages), assign: manages, acknowledge: !done && mine, block: !done && (mine || manages) }
  };
}

/* ---------------------------------------------------------------- media */

const MEDIA_STATE: Record<string, AssignmentState> = { needed: "todo", assigned: "todo", "in-progress": "in-progress", uploaded: "awaiting-review", selected: "done", done: "done" };

function productionRow(facts: Facts, row: ProductionAssignment): Assignment {
  const storyId = num(row.story);
  const context = storyContext(facts, storyId);
  const status = row.status ?? "needed";
  const base = MEDIA_STATE[status] ?? "todo";
  const open = base !== "done";
  const mine = assigned(facts, row.assignees);
  const manages = scopeManages(facts.scope, storyId);
  return {
    id: `production-${row.id}`, source: "production", kind: "media", recordId: row.id,
    title: row.title, typeLabel: label(PRODUCTION_TYPE_OPTIONS, row.type, "Media"),
    statusLabel: label(PRODUCTION_STATUS_OPTIONS, status, "Needed"), state: open && row.blockedReason ? "blocked" : base,
    assignees: persons(facts.people, row.assignees), acknowledgedIds: ackIds(row.acknowledgedBy),
    blockedReason: row.blockedReason ?? null, due: row.deadline ?? null, priority: null,
    ...context, path: `/collections/stories/${storyId}?view=plan&section=todo`, unscheduled: false,
    updatedAt: row.updatedAt ?? null, completedAt: open ? null : row.updatedAt ?? null,
    can: { complete: open && (mine || manages), reopen: false, assign: manages, acknowledge: open && mine, block: open && (mine || manages) }
  };
}

/* ------------------------------------------------------------ reporting */

function appointmentRow(facts: Facts, row: Appointment): Assignment {
  const storyId = num(row.story);
  const context = storyContext(facts, storyId);
  const done = row.status === "completed";
  const mine = assigned(facts, row.assignees);
  const manages = scopeManages(facts.scope, storyId);
  const exact = row.scheduleMode === "exact" && Boolean(row.startAt);
  return {
    id: `appointment-${row.id}`, source: "appointment", kind: "reporting", recordId: row.id,
    title: row.title, typeLabel: label(APPOINTMENT_KIND_OPTIONS, row.kind, "Appointment"),
    statusLabel: label(APPOINTMENT_STATUS_OPTIONS, row.status, "Planned"), state: done ? "done" : row.blockedReason ? "blocked" : "todo",
    assignees: persons(facts.people, row.assignees), acknowledgedIds: ackIds(row.acknowledgedBy),
    blockedReason: row.blockedReason ?? null, due: exact ? row.startAt! : row.scheduleMode === "window" ? row.windowStart ?? null : null, priority: null,
    ...context, path: `/collections/stories/${storyId}?view=plan&section=reporting&appointment=${row.id}`, unscheduled: !exact,
    updatedAt: row.updatedAt ?? null, completedAt: row.completedAt ?? null,
    can: { complete: !done && (mine || manages), reopen: false, assign: manages, acknowledge: !done && mine, block: !done && (mine || manages) }
  };
}

function interviewRow(facts: Facts, row: CollectionInterview): Assignment {
  const collectionId = num(row.collection);
  const done = row.status === "completed";
  const exact = row.scheduleMode === "exact" && Boolean(row.startAt);
  return {
    id: `interview-${row.id}`, source: "interview", kind: "reporting", recordId: row.id,
    title: `Interview: ${row.interviewee}`, typeLabel: "Shared interview",
    statusLabel: label(INTERVIEW_STATUS_OPTIONS, row.status, "Planned"), state: done ? "done" : row.status === "follow-up" ? "in-progress" : "todo",
    assignees: persons(facts.people, row.interviewers), acknowledgedIds: null, blockedReason: null,
    due: exact ? row.startAt! : row.scheduleMode === "window" ? row.windowStart ?? null : null, priority: null,
    story: null, section: null, projects: [{ id: collectionId, name: facts.projectNames.get(collectionId) ?? "Collection" }],
    path: `/collections?collection=${collectionId}&tab=reporting&interview=${row.id}`, unscheduled: !exact && !done,
    updatedAt: row.updatedAt ?? null, completedAt: done ? row.updatedAt ?? null : null, can: NO_ACTIONS
  };
}

/* --------------------------------------------------------------- stories */

const PHASE_STATE: Record<string, AssignmentState> = { pitch: "todo", reporting: "in-progress", drafting: "in-progress", review: "awaiting-review", ready: "awaiting-review", "on-hold": "blocked", published: "done", dropped: "cancelled" };
const PHASE_LABEL: Record<string, string> = { pitch: "Pitch", reporting: "Reporting", drafting: "Drafting", review: "In review", ready: "Ready to publish", "on-hold": "On hold", published: "Published", dropped: "Dropped" };

function storyRow(facts: Facts, story: Story, plan: StoryPlan, run: ReviewRun | undefined): Assignment | null {
  const phase = lifecyclePhase(plan.workflow, story._status);
  let state = PHASE_STATE[phase] ?? "todo";
  let statusLabel = PHASE_LABEL[phase] ?? "Pitch";
  if (state === "cancelled") return null;
  if (state === "done" && (!story.publishedAt || story.publishedAt < facts.cutoff)) return null;
  if (run?.status === "changes-requested" && state !== "done") { state = "in-progress"; statusLabel = "Changes requested"; }
  if (run?.status === "routing-failed" && state !== "done") { state = "blocked"; statusLabel = "Can't be sent for review"; }
  const writers = writerIds(facts.people, story, plan);
  const editor = relationId(plan.editor);
  const context = storyContext(facts, story.id);
  return {
    id: `story-${story.id}`, source: "story", kind: "story", recordId: story.id,
    title: story.headline?.trim() || "Untitled story", typeLabel: "Story",
    statusLabel, state,
    // The writers own the Story's work; its editor is listed with them, so "mine" and the person filter find it for both.
    assignees: persons(facts.people, editor === null ? writers : [...writers, editor]), acknowledgedIds: null,
    blockedReason: state === "blocked" ? (run?.status === "routing-failed" ? run.failure ?? "No reviewer could be found." : "On hold") : null,
    due: plan.deadline ?? null, priority: null,
    ...context, path: `/collections/stories/${story.id}`, unscheduled: false,
    updatedAt: story.updatedAt ?? null, completedAt: story.publishedAt ?? null, can: NO_ACTIONS
  };
}

function reviewRow(facts: Facts, run: ReviewRun, deadline: string | null): Assignment | null {
  const steps = runSteps(run);
  const open = steps.find((step) => step.state === "active");
  if (!open) return null;
  const storyId = num(run.story);
  const context = storyContext(facts, storyId);
  const reviewers = open.assigneeId !== null ? [open.assigneeId] : [...(open.queue?.userIds ?? [])];
  return {
    id: `review-${run.id}`, source: "review", kind: "review", recordId: run.id,
    title: context.story?.name ?? "Story", typeLabel: `${open.label} review`,
    statusLabel: open.assigneeId !== null ? "Waiting for review" : `Waiting for ${open.waitingFor ?? "a reviewer"}`, state: "todo",
    assignees: persons(facts.people, reviewers), acknowledgedIds: null, blockedReason: null,
    due: deadline, priority: null, ...context, path: `/collections/stories/${storyId}?view=review`, unscheduled: false,
    updatedAt: run.statusSince ?? run.updatedAt ?? null, completedAt: null, can: NO_ACTIONS
  };
}

/* ---------------------------------------------------------- distribution */

function distributionRow(facts: Facts, item: DistributionItem, approvalNeeded: (kind: string) => boolean): Assignment | null {
  if (!isDistributionState(item.state) || !isDestinationKind(item.destination)) return null;
  const storyId = num(item.story);
  const context = storyContext(facts, storyId);
  const state: AssignmentState = item.state === "planned" ? "todo"
    : item.state === "draft" || item.state === "scheduled" ? "in-progress"
    : item.state === "ready" ? (approvalNeeded(item.destination) && !item.approvedAt ? "awaiting-review" : "todo")
    : item.state === "failed" ? "blocked"
    : item.state === "skipped" ? "cancelled" : "done";
  if (state === "cancelled") return null;
  return {
    id: `distribution-${item.id}`, source: "distribution", kind: "distribution", recordId: item.id,
    title: context.story?.name ?? "Story", typeLabel: DESTINATIONS[item.destination].label,
    statusLabel: item.state === "ready" && state === "todo" ? "Ready to post" : distributionStateLabel(item.state, item.destination), state,
    assignees: persons(facts.people, item.owner ? [item.owner] : []), acknowledgedIds: null,
    blockedReason: item.state === "failed" ? item.failure ?? "Delivery failed" : null,
    due: item.scheduledFor ?? item.plannedFor ?? null, priority: null,
    ...context, path: `/collections/stories/${storyId}?tab=history&distribution=${item.id}`, unscheduled: false,
    updatedAt: item.updatedAt ?? null, completedAt: item.postedAt ?? null,
    can: { ...NO_ACTIONS, assign: atLeast(facts.ctx.user, "editor") && state !== "done" }
  };
}

/* --------------------------------------------------------------- loading */

async function settle<T>(label: string, errors: string[], read: () => Promise<T>, fallback: NoInfer<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    errors.push(label);
    return fallback;
  }
}

async function loadFacts(ctx: ScreenContext, errors: string[]) {
  const [people, scope, collections] = await Promise.all([loadPeople(ctx), storyScope(ctx.req), collectionScope(ctx.req)]);
  if (!scope) throw new APIError("Sign in to see assignments.", 401);
  const cutoff = new Date(ctx.now.getTime() - COMPLETED_DAYS * 86_400_000).toISOString();
  const cutoffDay = addDays(localDay(ctx.now, ctx.timeZone), -COMPLETED_DAYS);
  const recentlyClosed = (field: string): Where => ({ [field]: { greater_than_equal: cutoff } });
  // A source that fails reads as empty and is named in `errors`; the others still list.
  const empty = { docs: [] } as never;

  const [tasks, production, appointments, interviews, plans, runs, distribution, projectRows, sectionRows] = await Promise.all([
    settle("tasks", errors, () => ctx.req.payload.find({ collection: "tasks", where: { or: [{ state: { equals: "open" } }, recentlyClosed("completedAt"), { and: [{ completedAt: { exists: false } }, recentlyClosed("updatedAt")] }] }, select: { story: true, collection: true, title: true, assignees: true, due: true, priority: true, state: true, completedAt: true, blockedReason: true, acknowledgedBy: true, createdBy: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("media", errors, () => ctx.req.payload.find({ collection: "production-assignments", where: { or: [{ status: { not_in: ["selected", "done"] } }, recentlyClosed("updatedAt")] }, select: { story: true, title: true, type: true, status: true, assignees: true, deadline: true, blockedReason: true, acknowledgedBy: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("reporting", errors, () => ctx.req.payload.find({ collection: "appointments", where: { and: [{ status: { not_equals: "cancelled" } }, { or: [{ status: { not_equals: "completed" } }, recentlyClosed("completedAt")] }] }, select: { story: true, title: true, kind: true, status: true, scheduleMode: true, startAt: true, windowStart: true, assignees: true, blockedReason: true, acknowledgedBy: true, completedAt: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("shared interviews", errors, () => ctx.req.payload.find({ collection: "collection-interviews", where: { and: [{ status: { not_equals: "cancelled" } }, { or: [{ status: { not_equals: "completed" } }, recentlyClosed("updatedAt")] }] }, select: { collection: true, interviewee: true, status: true, scheduleMode: true, startAt: true, windowStart: true, interviewers: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("stories", errors, () => ctx.req.payload.find({ collection: "story-plans", where: { workflow: { not_equals: "dropped" } }, select: { story: true, workflow: true, editor: true, deadline: true, createdBy: true }, ...asUser(ctx) }), empty),
    settle("reviews", errors, () => ctx.req.payload.find({ collection: "review-runs", where: { status: { in: ["active", "changes-requested", "routing-failed"] } }, select: { story: true, status: true, steps: true, failure: true, statusSince: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("distribution", errors, () => ctx.req.payload.find({ collection: "distribution-items", where: { or: [{ state: { not_in: ["posted", "skipped"] } }, recentlyClosed("postedAt")] }, select: { story: true, destination: true, state: true, owner: true, plannedFor: true, scheduledFor: true, approvedAt: true, failure: true, postedAt: true, updatedAt: true }, ...asUser(ctx) }), empty),
    settle("projects", errors, () => ctx.req.payload.find({ collection: "collections", select: { name: true, stories: true, status: true }, ...asUser(ctx) }), empty),
    settle("sections", errors, () => ctx.req.payload.find({ collection: "sections", select: { name: true }, ...asUser(ctx) }), empty)
  ]);

  const storyIds = [...new Set([
    ...plans.docs.map((plan) => num(plan.story)), ...tasks.docs.map((task) => num(task.story)), ...production.docs.map((row) => num(row.story)),
    ...appointments.docs.map((row) => num(row.story)), ...runs.docs.map((run) => num(run.story)), ...distribution.docs.map((item) => num(item.story))
  ])].filter((id) => Number.isSafeInteger(id) && id > 0);
  // Stories as this reader may read them: a manager sees the draft headline, anyone else the published one.
  const stories = storyIds.length ? await settle("stories", errors, async () => {
    const [drafts, live] = await Promise.all([
      ctx.req.payload.find({ collection: "stories", draft: true, where: { id: { in: storyIds } }, select: { headline: true, section: true, contributors: true, _status: true, publishedAt: true, updatedAt: true }, ...asUser(ctx) }),
      ctx.req.payload.find({ collection: "stories", where: { id: { in: storyIds } }, select: { headline: true, section: true, contributors: true, _status: true, publishedAt: true, updatedAt: true }, ...asUser(ctx) })
    ]);
    const liveById = new Map((live.docs as Story[]).map((story) => [story.id, story]));
    const byId = new Map<number, Story>();
    for (const story of live.docs as Story[]) byId.set(story.id, story);
    for (const draft of drafts.docs as Story[]) {
      const current = liveById.get(draft.id);
      byId.set(draft.id, current?._status === "published" && !scopeManages(scope, draft.id) ? current : { ...draft, _status: current?._status ?? draft._status, publishedAt: current?.publishedAt ?? draft.publishedAt });
    }
    return byId;
  }, new Map<number, Story>()) : new Map<number, Story>();

  const projectNames = new Map<number, string>();
  const storyProjects = new Map<number, AssignmentRef[]>();
  const projects: AssignmentRef[] = [];
  for (const row of projectRows.docs as Array<{ id: number; name: string; status?: string | null; stories?: unknown }>) {
    projectNames.set(row.id, row.name);
    if (row.status !== "archived") projects.push({ id: row.id, name: row.name });
    for (const id of relationIds(row.stories)) {
      const list = storyProjects.get(Number(id)) ?? [];
      list.push({ id: row.id, name: row.name });
      storyProjects.set(Number(id), list);
    }
  }
  const sectionNames = new Map((sectionRows.docs as Array<{ id: number; name: string }>).map((row) => [row.id, row.name]));
  const facts: Facts = {
    ctx, people, scope, collections,
    storyTitles: new Map([...stories.values()].map((story) => [story.id, story.headline?.trim() || "Untitled story"])),
    storySections: new Map([...stories.values()].map((story) => [story.id, relationId(story.section) === null ? null : num(story.section)])),
    storyProjects, sectionNames, projectNames, cutoff
  };
  return {
    facts, stories, cutoffDay,
    tasks: tasks.docs as Task[], production: production.docs as ProductionAssignment[], appointments: appointments.docs as Appointment[],
    interviews: interviews.docs as CollectionInterview[], plans: plans.docs as StoryPlan[], runs: runs.docs as ReviewRun[],
    distribution: distribution.docs as DistributionItem[],
    projects: projects.sort((a, b) => a.name.localeCompare(b.name)),
    sections: [...sectionNames].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
  };
}

export async function assignmentsPayload(ctx: ScreenContext): Promise<AssignmentsPayload> {
  const errors: string[] = [];
  const loaded = await loadFacts(ctx, errors);
  const { facts, stories } = loaded;
  const rows: Assignment[] = [];
  const keep = (row: Assignment | null) => { if (row) rows.push(row); };

  // Work on a story the reader can no longer read (deleted, unpublished to them) is not listed.
  const readable = (storyId: unknown) => relationId(storyId) === null || stories.has(num(storyId));
  for (const task of loaded.tasks) if (readable(task.story)) keep(taskRow(facts, task));
  for (const row of loaded.production) if (readable(row.story)) keep(productionRow(facts, row));
  for (const row of loaded.appointments) if (readable(row.story)) keep(appointmentRow(facts, row));
  for (const row of loaded.interviews) keep(interviewRow(facts, row));

  const runByStory = new Map(loaded.runs.map((run) => [num(run.story), run]));
  const deadlineByStory = new Map<number, string | null>();
  for (const plan of loaded.plans) {
    const story = stories.get(num(plan.story));
    if (!story) continue;
    deadlineByStory.set(story.id, plan.deadline ?? null);
    keep(storyRow(facts, story, plan, runByStory.get(story.id)));
  }
  for (const run of loaded.runs) if (run.status === "active" && stories.has(num(run.story))) keep(reviewRow(facts, run, deadlineByStory.get(num(run.story)) ?? null));

  if (loaded.distribution.length) {
    const settings = await readDistributionSettings(ctx.req);
    const approvalNeeded = (kind: string) => Boolean(settings.destinations[kind as keyof typeof settings.destinations]?.requiresApproval);
    for (const item of loaded.distribution) if (readable(item.story)) keep(distributionRow(facts, item, approvalNeeded));
  }

  const people = [...facts.people.users.values()].map((user) => ({ id: Number(user.id), name: user.name, avatarUrl: userAvatar(facts.people, user.id) }));
  return {
    generatedAt: ctx.now.toISOString(),
    timezone: ctx.timeZone,
    viewer: { id: viewerId(facts), name: facts.people.users.get(String(ctx.user.id))?.name ?? "You", editor: atLeast(ctx.user, "editor") },
    assignments: rows,
    people,
    projects: loaded.projects,
    sections: loaded.sections,
    completedDays: COMPLETED_DAYS,
    errors: [...new Set(errors)]
  };
}

/** One assignment, freshly read as the account, or null when it is no longer visible. */
export async function assignmentById(ctx: ScreenContext, id: string): Promise<Assignment | null> {
  const parsed = parseAssignmentId(id);
  if (!parsed) return null;
  const payload = await assignmentsPayload(ctx);
  return payload.assignments.find((row) => row.id === `${parsed.source}-${parsed.recordId}`) ?? null;
}

/* --------------------------------------------------------------- actions */

const COLLECTION_FOR: Partial<Record<AssignmentSource, "tasks" | "production-assignments" | "appointments">> = {
  task: "tasks",
  production: "production-assignments",
  appointment: "appointments"
};
const TABLE_FOR = { tasks: "tasks", "production-assignments": "production_assignments", appointments: "appointments" } as const;

/** Serialize writers of one row, so two assignees acknowledging at once cannot overwrite each other. */
async function lockedUpdate<T>(req: PayloadRequest, table: string, id: number, run: () => Promise<T>): Promise<T> {
  const owns = await initTransaction(req);
  try {
    const transactionId = await req.transactionID;
    const db = (req.payload.db as unknown as PostgresAdapter).sessions[String(transactionId)]?.db;
    if (!db) throw new Error("Assignment changes require a database transaction.");
    await db.execute(sql`select id from ${sql.identifier(table)} where id = ${id} for update`);
    const result = await run();
    if (owns) await commitTransaction(req);
    return result;
  } catch (error) {
    if (owns) await killTransaction(req);
    throw error;
  }
}

function message(error: unknown): string {
  if (error instanceof APIError) return error.message;
  const status = (error as { status?: number })?.status;
  if (status === 403) return "You can't change this assignment.";
  if (status === 404) return "This assignment no longer exists.";
  return error instanceof Error && error.message ? error.message : "That didn't work. Try again.";
}

/** The data one action writes to a task, media assignment or appointment, given its current row. */
function patchFor(source: AssignmentSource, action: AssignmentActionInput, current: Record<string, unknown>, userId: number, editor: boolean, manages: boolean): Record<string, unknown> {
  const acknowledged = relationIds(current.acknowledgedBy);
  switch (action.action) {
    case "acknowledge":
      return { acknowledgedBy: acknowledged.some((id) => sameId(id, userId)) ? acknowledged : [...acknowledged, userId] };
    case "unacknowledge":
      return { acknowledgedBy: acknowledged.filter((id) => !sameId(id, userId)) };
    case "block": {
      const reason = String(action.reason ?? "").trim();
      if (!reason) throw new APIError("Say what it is waiting on.", 400);
      return { blockedReason: reason };
    }
    case "unblock":
      return { blockedReason: null };
    case "assign": {
      const assignee = action.assigneeId === null || action.assigneeId === undefined ? null : Number(action.assigneeId);
      if (assignee !== null && !Number.isSafeInteger(assignee)) throw new APIError("Choose someone to assign.", 400);
      return { assignees: assignee === null ? [] : [assignee] };
    }
    case "complete":
      if (source === "task") return { state: "completed", completedAt: new Date().toISOString(), blockedReason: null };
      if (source === "appointment") return { status: "completed", blockedReason: null };
      // Media: an assignee hands the work in (Uploaded, for an editor to choose from); the Story's managers close it.
      return { status: manages || editor ? "done" : "uploaded", blockedReason: null };
    case "reopen":
      if (source === "task") return { state: "open", completedAt: null };
      throw new APIError("Reopen this from its Story.", 400);
  }
}

async function runOne(ctx: ScreenContext, input: AssignmentActionInput, id: string): Promise<AssignmentActionResult> {
  const parsed = parseAssignmentId(id);
  if (!parsed) return { id, ok: false, error: "Unknown assignment." };
  try {
    if (parsed.source === "distribution") {
      if (input.action !== "assign") throw new APIError("Work on distribution from its Story or the Distribution desk.", 400);
      await updateDistribution(ctx, parsed.recordId, { owner: input.assigneeId ?? null });
      return { id, ok: true };
    }
    const collection = COLLECTION_FOR[parsed.source];
    if (!collection) throw new APIError(`Change ${SOURCE_KIND[parsed.source] === "story" ? "a Story" : "this"} where it lives.`, 400);
    await lockedUpdate(ctx.req, TABLE_FOR[collection], parsed.recordId, async () => {
      const found = await ctx.req.payload.find({ collection, where: { id: { equals: parsed.recordId } }, depth: 0, limit: 1, req: ctx.req, overrideAccess: false });
      const current = found.docs[0] as unknown as Record<string, unknown> | undefined;
      if (!current) throw new APIError("This assignment no longer exists or isn't yours to see.", 404);
      const scope = await storyScope(ctx.req);
      const manages = relationId(current.story) !== null && scopeManages(scope, current.story);
      const data = patchFor(parsed.source, input, current, Number(ctx.user.id), atLeast(ctx.user, "editor"), manages);
      await ctx.req.payload.update({ collection, id: parsed.recordId, data: data as never, depth: 0, req: ctx.req, overrideAccess: false });
    });
    return { id, ok: true };
  } catch (error) {
    return { id, ok: false, error: message(error) };
  }
}

export const BULK_LIMIT = 100;

/** One action over one or many assignments. Each item succeeds or fails on its own. */
export async function runAssignmentAction(ctx: ScreenContext, raw: unknown): Promise<{ results: AssignmentActionResult[] }> {
  const input = (raw && typeof raw === "object" ? raw : {}) as Partial<AssignmentActionInput>;
  if (!isAssignmentAction(input.action)) throw new APIError("Unknown action.", 400);
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.filter((id): id is string => typeof id === "string"))] : [];
  if (!ids.length) throw new APIError("Choose at least one assignment.", 400);
  if (ids.length > BULK_LIMIT) throw new APIError(`Change at most ${BULK_LIMIT} assignments at once.`, 400);
  const action: AssignmentActionInput = { action: input.action, ids, assigneeId: input.assigneeId ?? null, reason: typeof input.reason === "string" ? input.reason : undefined };
  const results: AssignmentActionResult[] = [];
  // In order, one at a time: each item's hooks (notifications, reminders, activity) run as they would alone.
  for (const id of ids) results.push(await runOne(ctx, action, id));
  return { results };
}
