import { APIError } from "payload";
import { stableSerialize } from "@byline/content";
import { scopeManages, storyScope } from "../access/story-context";
import { atLeast, relationId, relationIds } from "../access/user";
import { lockRow } from "../db/locks";
import type { SerializedNode } from "@byline/editor/passages";
import { activeDocument, collabDb } from "../collab/db";
import { checkpointStory } from "../collab/document";
import { changeDraft, targetsFor } from "../writing/draft";
import { digest } from "./config";
import { dateOnly, instant, normalizeAppointmentTiming, TimingError } from "../domain/schedule";
import { createStory } from "../newsroom/endpoints";
import { moveLifecycle } from "../newsroom/lifecycle";
import { lexicalToPlainText, plainTextToLexical, LIVE_TEXT_MAX } from "../newsroom/live-text";
import { submitForReview } from "../newsroom/review";
import { loadPeople, planFor, type ScreenContext } from "../newsroom/screen-models";
import type { Appointment, ProductionAssignment, Story, Task } from "../payload-types";
import type { LifecycleTransition } from "@byline/newsroom-screens/story/lifecycle";

const options = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 });
const conflict = () => new APIError("This record changed. Read the latest version before editing.", 409);
const requireChange = (data: object) => { if (!Object.keys(data).length) throw new APIError("Specify at least one change.", 400); };
const date = (value: string | null) => { try { return dateOnly(value) || null; } catch { throw new APIError("Use a real calendar date (YYYY-MM-DD).", 400); } };
const time = (value: string | null) => { try { return instant(value) || null; } catch { throw new APIError("Use an exact date and time with an explicit timezone.", 400); } };
const asIds = (value: unknown) => relationIds(value).map(Number);
const asId = (value: unknown) => relationId(value) === null ? null : Number(relationId(value));

export async function requireManager(ctx: ScreenContext, storyId: number) {
  if (!scopeManages(await storyScope(ctx.req), storyId)) throw new APIError("This story is unavailable to the connected account.", 403);
}

async function enabledUser(ctx: ScreenContext, id: number, editor = false) {
  const people = await loadPeople(ctx);
  const user = people.users.get(String(id));
  if (!user || (editor && user.role === "staff")) throw new APIError(editor ? "Choose an enabled editor." : "Choose an enabled staff member.", 400);
  return user;
}

/** Creation is the same dialog service, including the associated plan,
 * native hooks and author identity. Only the minimal pitch flow is exposed. */
export async function createPitch(ctx: ScreenContext, input: { title: string; sectionId?: number; writerIds?: number[]; deadline?: string }) {
  const people = await loadPeople(ctx);
  const writerIds = input.writerIds?.map((id) => {
    const person = asId(people.users.get(String(id))?.linkedPerson);
    if (!person) throw new APIError("Every writer must have an enabled account and linked byline.", 400);
    return person;
  });
  const result = await createStory(ctx, ctx.req, { title: input.title, sectionId: input.sectionId, writerIds, deadline: input.deadline === undefined ? undefined : date(input.deadline) });
  return { storyId: result.story.id, planRevision: result.revision, workspaceUrl: result.workspaceUrl };
}

export async function editableStory(ctx: ScreenContext, id: number) {
  await requireManager(ctx, id);
  return ctx.req.payload.findByID({ collection: "stories", id, draft: true, ...options(ctx) });
}

// The entire current draft (not an editable public snapshot) fences mutations.
// The digest detects changes even if two saves happen in the same millisecond.
export function draftRevision(doc: Story) {
  return digest(stableSerialize(doc));
}

type Node = { type?: unknown; children?: unknown; format?: unknown; style?: unknown; detail?: unknown; mode?: unknown; [key: string]: unknown };
function isNode(value: unknown): value is Node { return !!value && typeof value === "object" && !Array.isArray(value); }
function isPlainParagraph(node: unknown): boolean {
  // Refuse replacement of headings, formatting, links, embeds and any unknown
  // node. The append path keeps the existing Lexical state verbatim.
  return isNode(node) && node.type === "paragraph" && (!node.format || node.format === "") &&
    (!node.indent || node.indent === 0) && Array.isArray(node.children) &&
    node.children.every((child) => isNode(child) && (
      child.type === "linebreak" || (child.type === "text" && !child.format && !child.style && !child.detail && (!child.mode || child.mode === "normal"))
    ));
}

const DRAFT_TEXT_LIMIT = 20000;
const canReplaceBody = (doc: Story) => doc.contentFormat === "byline-v1" && (doc.body?.root.children ?? []).every(isPlainParagraph) && lexicalToPlainText(doc.body).length <= DRAFT_TEXT_LIMIT;

export async function readDraft(ctx: ScreenContext, id: number) {
  await requireManager(ctx, id);
  if (await isShared(ctx, id)) await checkpointStory(ctx.req, id);
  const doc = await editableStory(ctx, id);
  const body = doc.contentFormat === "byline-v1" ? lexicalToPlainText(doc.body) : "";
  return { id, headline: doc.headline, deck: doc.deck ?? null, sectionId: asId(doc.section),
    contributorPersonIds: asIds(doc.contributors), kicker: doc.kicker ?? null, topicIds: asIds(doc.topics), featuredMediaId: asId(doc.featuredMedia), featuredCaption: doc.featuredCaption ?? null, revision: draftRevision(doc),
    contentFormat: doc.contentFormat, bodyText: body.slice(0, DRAFT_TEXT_LIMIT), textTruncated: body.length > DRAFT_TEXT_LIMIT,
    // The plain-text projection omits rich/semantic blocks and is not a round-trip format.
    canReplaceBody: canReplaceBody(doc),
    published: doc._status === "published"
  };
}

/** Outside a shared draft one browser owns an open story. */
export async function refuseOpenEditor(ctx: ScreenContext, id: number) {
  // Payload's normal lock protection permits the same account. An agent
  // should not overwrite that account's open browser editor, either.
  const locks = await ctx.req.payload.find({
    collection: "payload-locked-documents", depth: 0, limit: 1, overrideAccess: true, req: ctx.req,
    where: { and: [
      { "document.relationTo": { equals: "stories" } }, { "document.value": { equals: id } },
      { updatedAt: { greater_than: new Date(Date.now() - 300_000).toISOString() } }
    ] }, select: {}
  });
  if (locks.totalDocs) throw new APIError("This story is open in an editor. Close it before making agent edits.", 409);
}

const isShared = async (ctx: ScreenContext, id: number) => Boolean(await activeDocument(await collabDb(ctx.req.payload, ctx.req), id));

export async function lockDraft(ctx: ScreenContext, id: number, expectedRevision: string) {
  await requireManager(ctx, id);
  const plan = await planFor(ctx, id);
  // Review transitions already lock the plan before touching the story.
  await lockRow(ctx.req, "story_plans", plan.id);
  await lockRow(ctx.req, "stories", id);
  const shared = await isShared(ctx, id);
  // Everything written together so far is saved first, so the revision covers it.
  if (shared) await checkpointStory(ctx.req, id);
  const doc = await editableStory(ctx, id);
  if (draftRevision(doc) !== expectedRevision) throw conflict();
  if (!shared) await refuseOpenEditor(ctx, id);
  return doc;
}

const addedNodes = (text: string) => (plainTextToLexical(text) as unknown as { root: { children: SerializedNode[] } }).root.children;

export async function updateDraft(ctx: ScreenContext, id: number, expectedRevision: string, patch: { headline?: string; deck?: string | null; sectionId?: number | null; kicker?: string | null; topicIds?: number[]; featuredMediaId?: number | null; featuredCaption?: string | null; writerIds?: number[]; body?: { mode: "append" | "replace"; text: string } }) {
  const doc = await lockDraft(ctx, id, expectedRevision);
  const data: Partial<Story> = {};
  if (patch.headline !== undefined) data.headline = patch.headline;
  if (patch.deck !== undefined) data.deck = patch.deck;
  if (patch.sectionId !== undefined) {
    if (patch.sectionId !== null) await ctx.req.payload.findByID({ collection: "sections", id: patch.sectionId, ...options(ctx) });
    data.section = patch.sectionId;
  }
  if (patch.kicker !== undefined) data.kicker = patch.kicker;
  if (patch.featuredCaption !== undefined) data.featuredCaption = patch.featuredCaption;
  if (patch.featuredMediaId !== undefined) {
    if (patch.featuredMediaId !== null) await ctx.req.payload.findByID({ collection: "media", id: patch.featuredMediaId, ...options(ctx) });
    data.featuredMedia = patch.featuredMediaId;
  }
  if (patch.topicIds !== undefined) {
    for (const id of patch.topicIds) await ctx.req.payload.findByID({ collection: "topics", id, ...options(ctx) });
    data.topics = patch.topicIds;
  }
  if (patch.writerIds !== undefined) {
    if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can assign writers through MCP.", 403);
    const people = await loadPeople(ctx);
    data.contributors = patch.writerIds.map((writerId) => {
      const person = asId(people.users.get(String(writerId))?.linkedPerson);
      if (!person) throw new APIError("Choose writers with enabled accounts and linked bylines.", 400);
      return person;
    });
  }
  if (patch.body) {
    if (doc.contentFormat !== "byline-v1") throw new APIError("Archived HTML cannot be edited through MCP.", 400);
    if (patch.body.mode === "replace" && !canReplaceBody(doc)) {
      throw new APIError("This draft has formatting or blocks that would be lost. Append instead, or edit it in Byline.", 409);
    }
    if (patch.body.text.length > LIVE_TEXT_MAX) throw new APIError("Write at most 5000 characters per operation.", 400);
    const next = plainTextToLexical(patch.body.text) as unknown as NonNullable<Story["body"]>;
    if (!next.root.children.length) throw new APIError("Give the draft some text.", 400);
    data.body = patch.body.mode === "append" && doc.body
      ? { ...doc.body, root: { ...doc.body.root, children: [...doc.body.root.children, ...next.root.children] } }
      : next;
  }
  requireChange(data);
  if (await isShared(ctx, id)) {
    // Written together: the change goes into the shared draft, where everyone sees it, beside whatever they are typing.
    const { body, ...fields } = data;
    await changeDraft(ctx.req, id, (draft) => ({
      fields, ...(body ? { passages: patch.body!.mode === "append"
        ? [...draft.passages.map((entry, from) => ({ from, node: entry.passage.node })), ...addedNodes(patch.body!.text).map((node) => ({ from: null, node }))]
        : targetsFor(draft.passages, body.root.children as never) } : {})
    }));
    return { storyId: id, revision: draftRevision(await editableStory(ctx, id)), savedAs: "draft" };
  }
  const saved = await ctx.req.payload.update({ collection: "stories", id, data, draft: true, overrideLock: false, ...options(ctx) });
  return { storyId: saved.id, revision: draftRevision(saved), savedAs: "draft" };
}

export async function updatePlan(ctx: ScreenContext, id: number, expectedRevision: number, patch: { deadline?: string | null; plannedPublication?: string | null; editorId?: number | null; brief?: string }) {
  await requireManager(ctx, id);
  const plan = await planFor(ctx, id);
  await lockRow(ctx.req, "story_plans", plan.id);
  const current = await planFor(ctx, id);
  if (Date.parse(current.updatedAt) !== expectedRevision) throw conflict();
  const data: { deadline?: string | null; plannedPublication?: string | null; editor?: number | null; brief?: string } = {};
  if ((patch.deadline !== undefined || patch.plannedPublication !== undefined || patch.editorId !== undefined) && !atLeast(ctx.user, "editor")) {
    throw new APIError("Only editors set deadlines, planned publication and assigned editors.", 403);
  }
  if (patch.deadline !== undefined) data.deadline = date(patch.deadline);
  if (patch.plannedPublication !== undefined) data.plannedPublication = time(patch.plannedPublication);
  if (patch.editorId !== undefined) {
    if (patch.editorId !== null) await enabledUser(ctx, patch.editorId, true);
    data.editor = patch.editorId;
  }
  if (patch.brief !== undefined) data.brief = patch.brief;
  requireChange(data);
  const updated = await ctx.req.payload.update({ collection: "story-plans", id: plan.id, data, ...options(ctx) });
  return { storyId: id, planRevision: Date.parse(updated.updatedAt) };
}
export async function readPlan(ctx: ScreenContext, id: number) {
  await requireManager(ctx, id);
  const plan = await planFor(ctx, id);
  return { storyId: id, revision: Date.parse(plan.updatedAt), brief: plan.brief ?? "", editorId: asId(plan.editor), deadline: plan.deadline ?? null, plannedPublication: plan.plannedPublication ?? null };
}
export async function transitionStory(ctx: ScreenContext, id: number, transition: LifecycleTransition, expectedRevision: number) {
  const result = await moveLifecycle(ctx, id, { transition, expectedRevision });
  return { storyId: id, phase: result.phase, planRevision: result.revision };
}
export async function sendForReview(ctx: ScreenContext, id: number, expectedRevision: string) {
  await lockDraft(ctx, id, expectedRevision);
  const result = await submitForReview(ctx, id);
  return { storyId: id, status: result.run?.status ?? null };
}

type WorkCollection = "tasks" | "appointments" | "production-assignments";
const tables = { tasks: "tasks", appointments: "appointments", "production-assignments": "production_assignments" } as const;
export async function workRecord<C extends WorkCollection>(ctx: ScreenContext, collection: C, id: number, expectedUpdatedAt?: string) {
  const find = () => ctx.req.payload.findByID({ collection, id, ...options(ctx) });
  if (expectedUpdatedAt !== undefined) {
    // Check visibility before acquiring a lock on a client-supplied ID.
    await find();
    await lockRow(ctx.req, tables[collection], id);
    const row = await find();
    if (row.updatedAt !== expectedUpdatedAt) throw conflict();
    return row;
  }
  return find();
}

export const taskView = (row: Task) => ({ id: row.id, storyId: asId(row.story), collectionId: asId(row.collection), meetingId: asId(row.meeting), title: row.title, assigneeIds: asIds(row.assignees), acknowledgedIds: asIds(row.acknowledgedBy), blockedReason: row.blockedReason ?? null, state: row.state ?? "open", priority: row.priority ?? "normal", dueAt: row.due ?? null, updatedAt: row.updatedAt });
export const appointmentView = (row: Appointment) => ({ id: row.id, storyId: asId(row.story), title: row.title, kind: row.kind, status: row.status, assigneeIds: asIds(row.assignees), acknowledgedIds: asIds(row.acknowledgedBy), blockedReason: row.blockedReason ?? null, scheduleMode: row.scheduleMode, startAt: row.startAt ?? null, endAt: row.endAt ?? null, windowStart: row.windowStart ?? null, windowEnd: row.windowEnd ?? null, updatedAt: row.updatedAt });
export const productionView = (row: ProductionAssignment) => ({ id: row.id, storyId: asId(row.story), title: row.title, type: row.type, status: row.status, assigneeIds: asIds(row.assignees), acknowledgedIds: asIds(row.acknowledgedBy), blockedReason: row.blockedReason ?? null, dueAt: row.deadline ?? null, mediaIds: asIds(row.media), updatedAt: row.updatedAt });

type TaskPatch = { title?: string; assigneeIds?: number[]; dueAt?: string | null; priority?: NonNullable<Task["priority"]>; state?: NonNullable<Task["state"]> };
function taskData(patch: TaskPatch) {
  const data: Partial<Task> = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.assigneeIds !== undefined) data.assignees = patch.assigneeIds;
  if (patch.dueAt !== undefined) data.due = time(patch.dueAt);
  if (patch.priority !== undefined) data.priority = patch.priority;
  if (patch.state !== undefined) { data.state = patch.state; data.completedAt = patch.state === "completed" ? new Date().toISOString() : null; }
  return data;
}
export async function createTask(ctx: ScreenContext, storyId: number | undefined, patch: TaskPatch & { title: string; collectionId?: number }) {
  if ((storyId === undefined) === (patch.collectionId === undefined)) throw new APIError("Choose exactly one story or collection.", 400);
  const row = await ctx.req.payload.create({ collection: "tasks", data: { ...taskData(patch), story: storyId, collection: patch.collectionId, title: patch.title, state: "open" }, ...options(ctx) });
  return { taskId: row.id, updatedAt: row.updatedAt };
}
export async function updateTask(ctx: ScreenContext, id: number, expectedUpdatedAt: string, patch: TaskPatch) {
  await workRecord(ctx, "tasks", id, expectedUpdatedAt);
  const data = taskData(patch);
  requireChange(data);
  const row = await ctx.req.payload.update({ collection: "tasks", id, data, overrideLock: false, ...options(ctx) });
  return { taskId: row.id, updatedAt: row.updatedAt };
}

type AppointmentPatch = { title?: string; kind?: Appointment["kind"]; status?: Appointment["status"]; assigneeIds?: number[]; timing?: {
  scheduleMode: Appointment["scheduleMode"]; startAt?: string; endAt?: string; windowStart?: string; windowEnd?: string;
} };
function appointmentData(patch: AppointmentPatch) {
  const data: Partial<Appointment> = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.kind !== undefined) data.kind = patch.kind;
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.assigneeIds !== undefined) data.assignees = patch.assigneeIds;
  if (patch.timing !== undefined) {
    try { Object.assign(data, normalizeAppointmentTiming(patch.timing)); }
    catch (error) { throw new APIError(error instanceof TimingError ? error.message : "Invalid appointment timing.", 400); }
  }
  return data;
}
export async function createAppointment(ctx: ScreenContext, storyId: number, patch: AppointmentPatch & { title: string; kind: Appointment["kind"]; timing: NonNullable<AppointmentPatch["timing"]> }) {
  const row = await ctx.req.payload.create({ collection: "appointments", data: { ...appointmentData(patch), story: storyId, title: patch.title, kind: patch.kind, status: patch.status ?? "planned", scheduleMode: patch.timing.scheduleMode }, ...options(ctx) });
  return { appointmentId: row.id, updatedAt: row.updatedAt };
}
export async function updateAppointment(ctx: ScreenContext, id: number, expectedUpdatedAt: string, patch: AppointmentPatch) {
  await workRecord(ctx, "appointments", id, expectedUpdatedAt);
  const data = appointmentData(patch);
  requireChange(data);
  const row = await ctx.req.payload.update({ collection: "appointments", id, data, overrideLock: false, ...options(ctx) });
  return { appointmentId: row.id, updatedAt: row.updatedAt };
}

type ProductionPatch = { mediaIds?: number[]; title?: string; type?: ProductionAssignment["type"]; status?: ProductionAssignment["status"]; assigneeIds?: number[]; dueAt?: string | null };
function productionData(patch: ProductionPatch) {
  const data: Partial<ProductionAssignment> = {};
  if (patch.title !== undefined) data.title = patch.title;
  if (patch.type !== undefined) data.type = patch.type;
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.assigneeIds !== undefined) data.assignees = patch.assigneeIds;
  if (patch.dueAt !== undefined) data.deadline = time(patch.dueAt);
  if (patch.mediaIds !== undefined) data.media = patch.mediaIds;
  return data;
}
export async function createProduction(ctx: ScreenContext, storyId: number, patch: ProductionPatch & { title: string; type: ProductionAssignment["type"] }) {
  const row = await ctx.req.payload.create({ collection: "production-assignments", data: { ...productionData(patch), story: storyId, title: patch.title, type: patch.type, status: patch.status ?? "needed" }, ...options(ctx) });
  return { assignmentId: row.id, updatedAt: row.updatedAt };
}
export async function updateProduction(ctx: ScreenContext, id: number, expectedUpdatedAt: string, patch: ProductionPatch) {
  const current = await workRecord(ctx, "production-assignments", id, expectedUpdatedAt);
  // Payload field restrictions silently omit these fields, so refuse rather
  // than telling an assigned participant that their change was saved.
  if (patch.title !== undefined || patch.type !== undefined || patch.assigneeIds !== undefined || patch.dueAt !== undefined) await requireManager(ctx, Number(relationId(current.story)));
  const data = productionData(patch);
  for (const id of patch.mediaIds ?? []) await ctx.req.payload.findByID({ collection: "media", id, ...options(ctx) });
  requireChange(data);
  const row = await ctx.req.payload.update({ collection: "production-assignments", id, data, overrideLock: false, ...options(ctx) });
  return { assignmentId: row.id, updatedAt: row.updatedAt };
}
