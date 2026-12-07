import type { EditorialActivityRecord } from "@byline/newsroom-screens/editorial/editorial-model";
import type { ProjectDecision, ProjectMilestone } from "@byline/newsroom-screens/collections/collection-model";
import { APIError } from "payload";
import { collectionCanManage, collectionScope } from "../access/collection-context";
import { relationId } from "../access/user";
import { inTransaction, lockRow } from "../db/locks";
import { storyActivity } from "../newsroom/story-activity";
import { userPerson, type People, type ScreenContext } from "../newsroom/screen-models";
import type { Collection as CollectionDoc, Task } from "../payload-types";

/**
 * A Project's milestones, decision log and activity
 * (docs/newsroom-coordination.md#phase-3). Both lists live on the Collection
 * record, so every change locks that row and rewrites the list from what is
 * stored now, never from a client's copy: two people ticking different
 * milestones at once both land.
 */

const asUser = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const });
type MilestoneRow = NonNullable<CollectionDoc["milestones"]>[number];
type DecisionRow = NonNullable<CollectionDoc["decisions"]>[number];

export type MilestoneInput = { label?: unknown; day?: unknown; done?: unknown };

export function milestoneDto(people: People, row: MilestoneRow): ProjectMilestone {
  return { id: String(row.id), label: row.label, day: row.day, done: row.done === true, doneAt: row.doneAt ?? null, doneBy: userPerson(people, row.doneBy) };
}

export function decisionDto(people: People, row: DecisionRow): ProjectDecision {
  return { id: String(row.id), text: row.text, decidedAt: row.decidedAt ?? "", decidedBy: userPerson(people, row.decidedBy) };
}

async function managed(ctx: ScreenContext, id: number, work: (doc: CollectionDoc) => Promise<void>) {
  if (!collectionCanManage(await collectionScope(ctx.req), id)) throw new APIError("Only this Project's lead, its team and editors can change it.", 403);
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "collections", id);
    const doc = await ctx.req.payload.findByID({ collection: "collections", id, depth: 0, disableErrors: true, ...asUser(ctx) });
    if (!doc) throw new APIError("That Project no longer exists.", 404);
    await work(doc as CollectionDoc);
  });
}

const stored = (doc: CollectionDoc) => (doc.milestones ?? []).map((row) => ({ id: row.id, label: row.label, day: row.day, done: row.done === true, doneAt: row.doneAt ?? null, doneBy: relationId(row.doneBy) }));

/** Adds a milestone, or changes one by its id. The hook sets who reached it and when. */
export async function saveMilestone(ctx: ScreenContext, id: number, milestoneId: string | null, input: MilestoneInput) {
  await managed(ctx, id, async (doc) => {
    const rows = stored(doc);
    const next = { label: input.label, day: input.day, done: input.done === true };
    if (milestoneId === null) rows.push({ id: undefined as never, label: String(next.label ?? ""), day: String(next.day ?? ""), done: next.done, doneAt: null, doneBy: null });
    else {
      const index = rows.findIndex((row) => row.id === milestoneId);
      if (index < 0) throw new APIError("That milestone is no longer on this Project.", 404);
      const row = rows[index]!;
      rows[index] = { ...row, ...(input.label !== undefined ? { label: String(input.label) } : {}), ...(input.day !== undefined ? { day: String(input.day) } : {}), ...(input.done !== undefined ? { done: input.done === true } : {}) };
    }
    // Soonest first, so the list reads as a timeline.
    rows.sort((a, b) => String(a.day).localeCompare(String(b.day)));
    await ctx.req.payload.update({ collection: "collections", id, data: { milestones: rows } as never, ...asUser(ctx) });
  });
}

export async function removeMilestone(ctx: ScreenContext, id: number, milestoneId: string) {
  await managed(ctx, id, async (doc) => {
    const rows = stored(doc);
    if (!rows.some((row) => row.id === milestoneId)) throw new APIError("That milestone is no longer on this Project.", 404);
    await ctx.req.payload.update({ collection: "collections", id, data: { milestones: rows.filter((row) => row.id !== milestoneId) } as never, ...asUser(ctx) });
  });
}

/** Appends one decision. Earlier ones are passed back exactly as stored; the hook refuses anything else. */
export async function addDecision(ctx: ScreenContext, id: number, text: unknown) {
  if (typeof text !== "string" || !text.trim()) throw new APIError("Write the decision down before recording it.", 400);
  await managed(ctx, id, async (doc) => {
    const rows = (doc.decisions ?? []).map((row) => ({ id: row.id, text: row.text, decidedBy: relationId(row.decidedBy), decidedAt: row.decidedAt }));
    await ctx.req.payload.update({ collection: "collections", id, data: { decisions: [...rows, { text }] } as never, ...asUser(ctx) });
  });
}

/**
 * What happened on the Project, newest first: its stories' activity (only
 * stories this reader may see, through Story activity's own access), its own
 * tasks, milestones reached and decisions. Derived from the records each time;
 * there is no second log to drift.
 */
export async function projectActivity(ctx: ScreenContext, doc: CollectionDoc, people: People, storyTitles: ReadonlyMap<number, string>, limit = 50): Promise<EditorialActivityRecord[]> {
  const tasks = await ctx.req.payload.find({ collection: "tasks", where: { and: [{ collection: { equals: doc.id } }, { story: { exists: false } }] }, depth: 0, pagination: false, select: { title: true, state: true, completedAt: true, createdAt: true, createdBy: true }, ...asUser(ctx) });
  const actor = (userId: unknown) => {
    const person = userPerson(people, userId);
    return person ? { id: Number(person.id), name: person.name } : null;
  };
  const own: EditorialActivityRecord[] = [
    ...(tasks.docs as Task[]).flatMap((task) => [
      { id: `task-${task.id}-created`, action: "project-task-created", summary: `Added a task: ${task.title}`, occurredAt: task.createdAt, actor: actor(task.createdBy) },
      ...(task.state === "completed" && task.completedAt ? [{ id: `task-${task.id}-completed`, action: "project-task-completed", summary: `Completed a task: ${task.title}`, occurredAt: task.completedAt, actor: null }] : [])
    ]),
    ...(doc.milestones ?? []).filter((row) => row.done && row.doneAt).map((row) => ({ id: `milestone-${row.id}`, action: "project-milestone-reached", summary: `Reached a milestone: ${row.label}`, occurredAt: row.doneAt!, actor: actor(row.doneBy) })),
    ...(doc.decisions ?? []).filter((row) => row.decidedAt).map((row) => ({ id: `decision-${row.id}`, action: "project-decision", summary: `Recorded a decision: ${row.text.length > 120 ? `${row.text.slice(0, 117)}…` : row.text}`, occurredAt: row.decidedAt!, actor: actor(row.decidedBy) }))
  ];
  const stories = await storyActivity(ctx, storyTitles, limit);
  return [...own, ...stories]
    .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || String(b.id).localeCompare(String(a.id)))
    .slice(0, limit);
}

/** Open milestones due by `day` (inclusive) on Projects this reader can see, for agendas and Home. */
export async function milestonesDue(ctx: ScreenContext, throughDay: string) {
  const found = await ctx.req.payload.find({ collection: "collections", where: { and: [{ status: { not_equals: "archived" } }, { "milestones.done": { not_equals: true } }] }, depth: 0, pagination: false, select: { name: true, milestones: true }, ...asUser(ctx) });
  return (found.docs as CollectionDoc[]).flatMap((doc) => (doc.milestones ?? [])
    .filter((row) => !row.done && row.day <= throughDay)
    .map((row) => ({ projectId: doc.id, projectName: doc.name, milestoneId: String(row.id), label: row.label, day: row.day })))
    .sort((a, b) => a.day.localeCompare(b.day) || a.projectName.localeCompare(b.projectName));
}

