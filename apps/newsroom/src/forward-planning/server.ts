import { APIError, type Where } from "payload";
import { atLeast, relationId } from "../access/user";
import { inTransaction, lockRow } from "../db/locks";
import { addDays, localDay, localToInstant } from "../domain/dates";
import type { Event, EventPlan } from "../payload-types";
import { readableStories, type ScreenContext } from "../newsroom/screen-models";
import {
  comparePlanned,
  eventChange,
  FORWARD_DAYS,
  isDecision,
  isOutputKind,
  MAX_FORWARD_DAYS,
  parsePlanKey,
  planningCounts,
  PLAN_LIMITS,
  type AffectedAppointment,
  type ForwardPlanningPayload,
  type PlannedEvent,
  type PlannedEventDetail
} from "./model";

/**
 * Forward planning's read model and writes (docs/newsroom-coordination.md#phase-2).
 * Reads run as the signed-in user; writes go through the `event-plans`
 * collection with `overrideAccess: false` under a row lock, so a plan's lead
 * and an editor saving at once cannot overwrite each other unseen.
 */

const asUser = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 });
const EVENT_SELECT = { title: true, startAt: true, endAt: true, allDay: true, location: true, eventType: true, eventStatus: true } as const;

type Range = { from: string; to: string };

/** The newsroom days [from, to] as instants. */
function instants(ctx: ScreenContext, range: Range) {
  return { start: localToInstant(`${range.from}T00:00`, ctx.timeZone), end: localToInstant(`${addDays(range.to, 1)}T00:00`, ctx.timeZone) };
}

async function loadNames(ctx: ScreenContext, ids: number[]): Promise<Map<number, string>> {
  if (!ids.length) return new Map();
  const users = await ctx.req.payload.find({ collection: "users", where: { id: { in: ids } }, select: { name: true }, pagination: false, ...asUser(ctx) });
  return new Map(users.docs.map((user) => [user.id, user.name || "Someone"]));
}

function toPlanned(ctx: ScreenContext, event: Pick<Event, "id" | "title" | "startAt" | "endAt" | "allDay" | "location" | "eventType" | "eventStatus"> | null, plan: EventPlan | null, names: Map<number, string>, stories: Map<number, string>): PlannedEvent {
  const editor = atLeast(ctx.user, "editor");
  const leadId = plan ? relationId(plan.lead) : null;
  const lead = leadId === null ? null : { id: Number(leadId), name: names.get(Number(leadId)) ?? "Someone" };
  return {
    key: plan ? `plan-${plan.id}` : `event-${event!.id}`,
    eventId: event?.id ?? null,
    planId: plan?.id ?? null,
    title: event?.title ?? plan?.title ?? "Untitled event",
    startAt: event?.startAt ?? plan!.startAt!,
    endAt: (event ? event.endAt : plan?.endAt) ?? null,
    allDay: Boolean(event ? event.allDay : plan?.allDay),
    location: (event ? event.location : plan?.location) ?? null,
    eventType: event?.eventType ?? null,
    cancelled: event?.eventStatus === "canceled",
    private: event === null,
    decision: plan ? (isDecision(plan.decision) ? plan.decision : "undecided") : null,
    lead,
    projectId: plan ? (relationId(plan.collection) as number | null) : null,
    sectionId: plan ? (relationId(plan.section) as number | null) : null,
    notes: plan?.notes ?? null,
    outputs: (plan?.outputs ?? []).map((output) => {
      const storyId = relationId(output.story) as number | null;
      return { id: output.id ?? "", kind: isOutputKind(output.kind) ? output.kind : "other", note: output.note ?? null, storyId, storyTitle: storyId === null ? null : stories.get(storyId) ?? null };
    }),
    change: event && plan ? eventChange(event, { startAt: plan.seenStartAt ?? null, status: plan.seenStatus ?? null }) : null,
    updatedAt: plan?.updatedAt ?? null,
    can: { plan: editor && plan === null, edit: editor && plan !== null, editOutputs: plan !== null && (editor || lead?.id === ctx.user.id) }
  };
}

async function decorate(ctx: ScreenContext, pairs: Array<{ event: Event | null; plan: EventPlan | null }>): Promise<PlannedEvent[]> {
  const leadIds = [...new Set(pairs.map(({ plan }) => Number(relationId(plan?.lead))).filter((id) => id > 0))];
  const storyIds = [...new Set(pairs.flatMap(({ plan }) => (plan?.outputs ?? []).map((output) => Number(relationId(output.story))).filter((id) => id > 0)))];
  const [names, readable] = await Promise.all([loadNames(ctx, leadIds), readableStories(ctx, storyIds, { headline: true })]);
  const stories = new Map(readable.map((story) => [story.id, story.headline?.trim() || "Untitled story"]));
  return pairs.map(({ event, plan }) => toPlanned(ctx, event, plan, names, stories)).sort(comparePlanned);
}

/**
 * Every event on the horizon with its plan, if any: published public events
 * that start or run in [from, to], private plans in the range, and plans
 * whose event has moved out of it (so the move is not lost).
 */
export async function plannedEvents(ctx: ScreenContext, range: Range): Promise<PlannedEvent[]> {
  const { start, end } = instants(ctx, range);
  const overlaps = (startField: string, endField: string): Where => ({ and: [{ [startField]: { less_than: end } }, { or: [{ [startField]: { greater_than_equal: start } }, { [endField]: { greater_than_equal: start } }] }] });
  const [events, plans] = await Promise.all([
    ctx.req.payload.find({ collection: "events", where: { and: [{ _status: { equals: "published" } }, overlaps("startAt", "endAt")] }, select: EVENT_SELECT, sort: "startAt", pagination: false, ...asUser(ctx) }),
    ctx.req.payload.find({
      collection: "event-plans",
      where: { or: [{ and: [{ event: { exists: false } }, overlaps("startAt", "endAt")] }, { and: [{ event: { exists: true } }, { seenStartAt: { greater_than_equal: start } }, { seenStartAt: { less_than: end } }] }] },
      pagination: false,
      ...asUser(ctx)
    })
  ]);
  const eventRows = new Map((events.docs as Event[]).map((event) => [event.id, event]));
  const eventIds = [...eventRows.keys()];
  const linked = eventIds.length
    ? await ctx.req.payload.find({ collection: "event-plans", where: { event: { in: eventIds } }, pagination: false, ...asUser(ctx) })
    : { docs: [] as EventPlan[] };
  const planRows = new Map<number, EventPlan>([...(plans.docs as EventPlan[]), ...(linked.docs as EventPlan[])].map((plan) => [plan.id, plan]));
  // Plans whose event has left the range: read that event so its new time and status are shown.
  const missing = [...planRows.values()].map((plan) => Number(relationId(plan.event))).filter((id) => id > 0 && !eventRows.has(id));
  if (missing.length) {
    const extra = await ctx.req.payload.find({ collection: "events", where: { id: { in: missing } }, select: EVENT_SELECT, pagination: false, ...asUser(ctx) });
    for (const event of extra.docs as Event[]) eventRows.set(event.id, event);
  }
  const planned = new Set<number>();
  const pairs: Array<{ event: Event | null; plan: EventPlan | null }> = [];
  for (const plan of planRows.values()) {
    const eventId = Number(relationId(plan.event));
    if (eventId > 0) {
      const event = eventRows.get(eventId);
      if (!event) continue;
      planned.add(eventId);
      pairs.push({ event, plan });
    } else pairs.push({ event: null, plan });
  }
  for (const event of events.docs as Event[]) if (!planned.has(event.id)) pairs.push({ event, plan: null });
  return decorate(ctx, pairs);
}

export function forwardRange(ctx: ScreenContext, days: unknown): Range {
  const count = Math.min(MAX_FORWARD_DAYS, Math.max(1, Number.isSafeInteger(Number(days)) && Number(days) > 0 ? Number(days) : FORWARD_DAYS));
  const from = localDay(ctx.now, ctx.timeZone);
  return { from, to: addDays(from, count - 1) };
}

export async function forwardPlanning(ctx: ScreenContext, range: Range): Promise<ForwardPlanningPayload> {
  const editor = atLeast(ctx.user, "editor");
  const [items, people] = await Promise.all([
    plannedEvents(ctx, range),
    editor ? ctx.req.payload.find({ collection: "users", where: { enabled: { equals: true } }, select: { name: true }, sort: "name", pagination: false, ...asUser(ctx) }) : Promise.resolve({ docs: [] as Array<{ id: number; name?: string | null }> })
  ]);
  return { timezone: ctx.timeZone, ...range, items, counts: planningCounts(items), canPlan: editor, people: people.docs.map((user) => ({ id: user.id, name: user.name || "Someone" })) };
}

async function readPlan(ctx: ScreenContext, id: number): Promise<EventPlan> {
  const plan = await ctx.req.payload.findByID({ collection: "event-plans", id, ...asUser(ctx) }).catch(() => null);
  if (!plan) throw new APIError("That plan no longer exists.", 404);
  return plan as EventPlan;
}

async function readEvent(ctx: ScreenContext, id: number): Promise<Event> {
  const event = await ctx.req.payload.findByID({ collection: "events", id, ...asUser(ctx) }).catch(() => null);
  if (!event || (event as Event)._status !== "published") throw new APIError("That event isn't on the calendar.", 404);
  return event as Event;
}

/** Exact appointments on the plan's output stories on the day it used to be, for an editor to move or cancel. Never changed automatically. */
async function affectedAppointments(ctx: ScreenContext, item: PlannedEvent): Promise<AffectedAppointment[]> {
  if (!item.change) return [];
  const storyIds = item.outputs.map((output) => output.storyId).filter((id): id is number => id !== null);
  const day = localDay(item.change.previousStartAt ?? item.startAt, ctx.timeZone);
  if (!storyIds.length) return [];
  const { start, end } = instants(ctx, { from: day, to: day });
  const rows = await ctx.req.payload.find({
    collection: "appointments",
    where: { and: [{ story: { in: storyIds } }, { scheduleMode: { equals: "exact" } }, { status: { not_in: ["cancelled", "completed"] } }, { startAt: { greater_than_equal: start } }, { startAt: { less_than: end } }] },
    select: { story: true, title: true, startAt: true },
    sort: "startAt",
    pagination: false,
    ...asUser(ctx)
  });
  const titles = new Map(item.outputs.map((output) => [output.storyId, output.storyTitle]));
  return rows.docs.map((row) => ({ id: row.id, title: row.title, storyId: Number(relationId(row.story)), storyTitle: titles.get(Number(relationId(row.story))) ?? "Story", startAt: row.startAt! }));
}

export async function plannedEventDetail(ctx: ScreenContext, key: string): Promise<PlannedEventDetail> {
  const parsed = parsePlanKey(key);
  if (!parsed) throw new APIError("Unknown event.", 404);
  if (parsed.kind === "event") {
    const event = await readEvent(ctx, parsed.id);
    const existing = await ctx.req.payload.find({ collection: "event-plans", where: { event: { equals: event.id } }, limit: 1, ...asUser(ctx) });
    const [item] = await decorate(ctx, [{ event, plan: (existing.docs[0] as EventPlan | undefined) ?? null }]);
    return { ...item!, affectedAppointments: await affectedAppointments(ctx, item!) };
  }
  const plan = await readPlan(ctx, parsed.id);
  const eventId = Number(relationId(plan.event));
  const event = eventId > 0 ? await ctx.req.payload.findByID({ collection: "events", id: eventId, ...asUser(ctx) }).catch(() => null) as Event | null : null;
  const [item] = await decorate(ctx, [{ event, plan }]);
  return { ...item!, affectedAppointments: await affectedAppointments(ctx, item!) };
}

/* ---------------------------------------------------------------- writes */

type PlanInput = {
  eventId?: unknown;
  title?: unknown;
  startAt?: unknown;
  endAt?: unknown;
  allDay?: unknown;
  location?: unknown;
  decision?: unknown;
  leadId?: unknown;
  sectionId?: unknown;
  projectId?: unknown;
  notes?: unknown;
  outputs?: unknown;
  expectedUpdatedAt?: unknown;
};

const optionalId = (value: unknown, label: string): number | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new APIError(`Choose a valid ${label}.`, 400);
  return id;
};
const optionalText = (value: unknown, max: number): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw new APIError("Use text.", 400);
  const text = value.trim();
  if (text.length > max) throw new APIError(`Keep it under ${max} characters.`, 400);
  return text || null;
};
/** An instant, or a newsroom wall time (`YYYY-MM-DDTHH:mm`, as the date pickers give) read in the newsroom timezone. */
const optionalInstant = (value: unknown, timeZone: string): string | null | undefined => {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(String(value))) return localToInstant(String(value).slice(0, 16), timeZone);
  const at = Date.parse(String(value));
  if (!Number.isFinite(at)) throw new APIError("Use a valid date and time.", 400);
  return new Date(at).toISOString();
};

function outputsFrom(value: unknown) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > PLAN_LIMITS.outputs) throw new APIError(`A plan has at most ${PLAN_LIMITS.outputs} outputs.`, 400);
  return value.map((raw) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    if (!isOutputKind(row.kind)) throw new APIError("Choose what each output is.", 400);
    return { ...(typeof row.id === "string" && row.id ? { id: row.id } : {}), kind: row.kind, story: optionalId(row.storyId, "story") ?? null, note: optionalText(row.note, PLAN_LIMITS.outputNote) ?? null };
  });
}

/** Only the fields an input names, so a lead's save never clears an editor's fields. */
function planData(input: PlanInput, { editor, timeZone }: { editor: boolean; timeZone: string }) {
  const data: Record<string, unknown> = {};
  const set = (key: string, value: unknown) => { if (value !== undefined) data[key] = value; };
  if (editor) {
    set("title", optionalText(input.title, PLAN_LIMITS.title));
    set("startAt", optionalInstant(input.startAt, timeZone));
    set("endAt", optionalInstant(input.endAt, timeZone));
    if (input.allDay !== undefined) data.allDay = input.allDay === true;
    set("location", optionalText(input.location, PLAN_LIMITS.location));
    if (input.decision !== undefined) {
      if (!isDecision(input.decision)) throw new APIError("Choose cover, skip or undecided.", 400);
      data.decision = input.decision;
    }
    set("lead", optionalId(input.leadId, "lead"));
    set("section", optionalId(input.sectionId, "section"));
    set("collection", optionalId(input.projectId, "project"));
  }
  set("notes", optionalText(input.notes, PLAN_LIMITS.notes));
  set("outputs", outputsFrom(input.outputs));
  return data;
}

export async function createPlan(ctx: ScreenContext, input: PlanInput): Promise<PlannedEventDetail> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can plan coverage.", 403);
  const eventId = optionalId(input.eventId, "event");
  if (eventId) {
    await readEvent(ctx, eventId);
    const existing = await ctx.req.payload.find({ collection: "event-plans", where: { event: { equals: eventId } }, limit: 1, ...asUser(ctx) });
    if (existing.docs.length) throw new APIError("This event already has a plan. Open it to change it.", 409);
  }
  const created = await ctx.req.payload.create({ collection: "event-plans", data: { ...planData(input, { editor: true, timeZone: ctx.timeZone }), ...(eventId ? { event: eventId } : {}) } as never, ...asUser(ctx) });
  return plannedEventDetail(ctx, `plan-${created.id}`);
}

export async function updatePlan(ctx: ScreenContext, id: number, input: PlanInput): Promise<PlannedEventDetail> {
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "event_plans", id);
    const plan = await readPlan(ctx, id);
    const editor = atLeast(ctx.user, "editor");
    if (!editor && Number(relationId(plan.lead)) !== ctx.user.id) throw new APIError("Only editors and the plan's lead can change it.", 403);
    if (typeof input.expectedUpdatedAt === "string" && input.expectedUpdatedAt !== plan.updatedAt) throw new APIError("Someone else changed this plan. Review it and try again.", 409);
    const data = planData(input, { editor, timeZone: ctx.timeZone });
    if (!Object.keys(data).length) return;
    await ctx.req.payload.update({ collection: "event-plans", id, data: data as never, ...asUser(ctx) });
  });
  return plannedEventDetail(ctx, `plan-${id}`);
}

/** An editor has seen the event's move or cancellation: stop flagging it. */
export async function acknowledgeChange(ctx: ScreenContext, id: number, expected?: { startAt: string; cancelled: boolean }): Promise<PlannedEventDetail> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can acknowledge an event change.", 403);
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "event_plans", id);
    const plan = await readPlan(ctx, id);
    const eventId = Number(relationId(plan.event));
    if (!(eventId > 0)) throw new APIError("Private events don't change on their own.", 400);
    await lockRow(ctx.req, "events", eventId);
    const event = await ctx.req.payload.findByID({ collection: "events", id: eventId, ...asUser(ctx) });
    // An MCP client may have read the event before a second reschedule. Fence
    // the state being acknowledged as well as the plan's own revision.
    if (expected && (event._status !== "published" || Date.parse(expected.startAt) !== Date.parse(event.startAt) || expected.cancelled !== (event.eventStatus === "canceled") || !eventChange(event, { startAt: plan.seenStartAt ?? null, status: plan.seenStatus ?? null }))) {
      throw new APIError("The event changed or no longer needs acknowledgment. Read it again.", 409);
    }
    await ctx.req.payload.update({ collection: "event-plans", id, data: { seenStartAt: event.startAt, seenStatus: event.eventStatus ?? "scheduled" } as never, ...asUser(ctx) });
  });
  return plannedEventDetail(ctx, `plan-${id}`);
}

export async function deletePlan(ctx: ScreenContext, id: number): Promise<{ deleted: number }> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can remove a plan.", 403);
  await readPlan(ctx, id);
  await ctx.req.payload.delete({ collection: "event-plans", id, ...asUser(ctx) });
  return { deleted: id };
}
