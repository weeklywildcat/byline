import { APIError } from "payload";
import { atLeast, relationId, relationIds } from "../access/user";
import { assignmentsPayload } from "../assignments/server";
import { isOpenState, isOverdue } from "../assignments/model";
import { inTransaction, lockRow } from "../db/locks";
import { addDays, localDay, localToInstant } from "../domain/dates";
import { ASSIGNMENTS_PATH } from "../domain/navigation";
import { forwardPlanning } from "../forward-planning/server";
import { needsDecision } from "../forward-planning/model";
import { readableStories, type ScreenContext } from "../newsroom/screen-models";
import { milestonesDue } from "../projects/records";
import type { Meeting, Task } from "../payload-types";
import { MEETING_LIMITS, seriesKey } from "../collections/Meetings";
import {
  AGENDA_DAYS,
  AGENDA_LIMIT,
  compareActionItems,
  isMeetingStatus,
  type ActionItem,
  type ActionItemInput,
  type AgendaItem,
  type MeetingAgenda,
  type MeetingDetail,
  type MeetingInput,
  type MeetingPerson,
  type MeetingSummary
} from "./model";

/**
 * Meetings (docs/newsroom-coordination.md#phase-3). Every read is as the
 * signed-in account; the agenda is composed from read models that already
 * apply their own access, so it never shows a reader work they couldn't open.
 */

const asUser = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const });
const num = (value: unknown) => Number(relationId(value));
type Names = Map<number, string>;

async function names(ctx: ScreenContext): Promise<Names> {
  const users = await ctx.req.payload.find({ collection: "users", where: { enabled: { equals: true } }, select: { name: true }, sort: "name", pagination: false, depth: 0, ...asUser(ctx) });
  return new Map(users.docs.map((user) => [user.id, user.name || "Someone"]));
}
const person = (people: Names, id: unknown): MeetingPerson | null => {
  const key = num(id);
  const name = people.get(key);
  return name ? { id: key, name } : null;
};

function instant(value: unknown, timeZone: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new APIError("Use a date and time like 2026-12-09T15:30.", 400);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return localToInstant(value, timeZone);
  const at = Date.parse(value);
  if (!Number.isFinite(at)) throw new APIError("Use a date and time like 2026-12-09T15:30.", 400);
  return new Date(at).toISOString();
}

function summary(people: Names, doc: Meeting): MeetingSummary {
  return {
    id: doc.id,
    title: doc.title,
    startAt: doc.startAt,
    endAt: doc.endAt ?? null,
    series: doc.series ?? null,
    location: doc.location ?? null,
    status: isMeetingStatus(doc.status) ? doc.status : "scheduled",
    attendees: relationIds(doc.attendees).map((id) => person(people, id)).filter((row): row is MeetingPerson => row !== null)
  };
}

async function readMeeting(ctx: ScreenContext, id: number): Promise<Meeting> {
  const doc = await ctx.req.payload.findByID({ collection: "meetings", id, depth: 0, disableErrors: true, ...asUser(ctx) });
  if (!doc) throw new APIError("That meeting doesn't exist or you can't see it.", 404);
  return doc as Meeting;
}

const isAttendee = (ctx: ScreenContext, doc: Meeting) => relationIds(doc.attendees).some((id) => num(id) === Number(ctx.user.id));

function actionItem(people: Names, task: Task, meetings: Map<number, Pick<Meeting, "id" | "title" | "startAt">>): ActionItem | null {
  const meeting = meetings.get(num(task.meeting));
  if (!meeting) return null;
  return {
    id: task.id,
    title: task.title,
    assignee: person(people, relationIds(task.assignees)[0]),
    due: task.due ?? null,
    done: task.state === "completed",
    meeting: { id: meeting.id, title: meeting.title, startAt: meeting.startAt },
    path: `${ASSIGNMENTS_PATH}?item=task-${task.id}`
  };
}

/** Meetings in the newsroom days [from, to], for the Calendar. */
export async function meetingsInRange(ctx: ScreenContext, start: string, end: string): Promise<MeetingSummary[]> {
  const [found, people] = await Promise.all([
    ctx.req.payload.find({ collection: "meetings", where: { and: [{ startAt: { greater_than_equal: start } }, { startAt: { less_than: end } }] }, sort: "startAt", depth: 0, pagination: false, ...asUser(ctx) }),
    names(ctx)
  ]);
  return (found.docs as Meeting[]).map((doc) => summary(people, doc));
}

/**
 * The agenda, read live for the meeting's day and the two weeks after it:
 * open pitches, events still needing a coverage decision (or changed since
 * planning), overdue and blocked assignments, Project milestones due, and
 * open action items from earlier meetings in the series.
 */
async function agenda(ctx: ScreenContext, doc: Meeting, people: Names): Promise<MeetingAgenda> {
  const from = localDay(doc.startAt, ctx.timeZone);
  const to = addDays(from, AGENDA_DAYS);
  const errors: string[] = [];
  const safe = async <T,>(what: string, work: () => Promise<T>, fallback: T): Promise<T> => {
    try { return await work(); } catch { errors.push(what); return fallback; }
  };
  const [pitches, coverage, work, milestones, carriedForward] = await Promise.all([
    safe("pitches", async () => {
      const plans = await ctx.req.payload.find({ collection: "story-plans", where: { workflow: { equals: "pitch" } }, sort: "-updatedAt", limit: AGENDA_LIMIT, depth: 0, select: { story: true, deadline: true }, ...asUser(ctx) });
      const stories = await readableStories(ctx, plans.docs.map((plan) => num(plan.story)), { headline: true });
      const titles = new Map(stories.map((story) => [story.id, story.headline?.trim() || "Untitled story"]));
      return plans.docs.filter((plan) => titles.has(num(plan.story))).map((plan): AgendaItem => ({
        id: `pitch-${num(plan.story)}`, title: titles.get(num(plan.story))!, detail: plan.deadline ? `Pitch · due ${plan.deadline}` : "Pitch", path: `/collections/stories/${num(plan.story)}`, tone: null
      }));
    }, [] as AgendaItem[]),
    safe("coverage", async () => {
      const plan = await forwardPlanning(ctx, { from, to });
      return plan.items.filter((item) => needsDecision(item) || item.change).slice(0, AGENDA_LIMIT).map((item): AgendaItem => ({
        id: item.key, title: item.title,
        detail: item.change?.cancelled ? "Cancelled since planning" : item.change?.moved ? "Moved since planning" : "Needs a coverage decision",
        path: `/calendar?plan=${item.key}`, tone: item.change ? "changed" : "undecided"
      }));
    }, [] as AgendaItem[]),
    safe("assignments", async () => {
      const payload = await assignmentsPayload(ctx);
      const clock = { now: ctx.now, timeZone: ctx.timeZone };
      return payload.assignments
        .filter((row) => isOpenState(row.state) && (row.state === "blocked" || isOverdue(row, clock)))
        .sort((a, b) => (a.state === "blocked" ? 0 : 1) - (b.state === "blocked" ? 0 : 1) || String(a.due ?? "").localeCompare(String(b.due ?? "")))
        .slice(0, AGENDA_LIMIT)
        .map((row): AgendaItem => ({
          id: row.id, title: row.title,
          detail: [row.state === "blocked" ? `Blocked${row.blockedReason ? `: ${row.blockedReason}` : ""}` : "Overdue", row.assignees.map((p) => p.name).join(", "), row.story?.name].filter(Boolean).join(" · "),
          path: `${ASSIGNMENTS_PATH}?item=${row.id}`, tone: row.state === "blocked" ? "blocked" : "overdue"
        }));
    }, [] as AgendaItem[]),
    safe("milestones", async () => (await milestonesDue(ctx, to)).slice(0, AGENDA_LIMIT).map((row): AgendaItem => ({
      id: `milestone-${row.milestoneId}`, title: row.label, detail: `${row.projectName} · ${row.day}`, path: `/collections?collection=${row.projectId}`, tone: row.day < localDay(ctx.now, ctx.timeZone) ? "overdue" : "due"
    })), [] as AgendaItem[]),
    safe("action items", async () => {
      if (!doc.series) return [] as ActionItem[];
      const earlier = await ctx.req.payload.find({ collection: "meetings", where: { and: [{ series: { equals: doc.series } }, { startAt: { less_than: doc.startAt } }] }, depth: 0, pagination: false, select: { title: true, startAt: true }, ...asUser(ctx) });
      if (!earlier.docs.length) return [] as ActionItem[];
      const meetings = new Map(earlier.docs.map((row) => [row.id, row as Pick<Meeting, "id" | "title" | "startAt">]));
      const tasks = await ctx.req.payload.find({ collection: "tasks", where: { and: [{ meeting: { in: [...meetings.keys()] } }, { state: { equals: "open" } }] }, depth: 0, pagination: false, ...asUser(ctx) });
      return (tasks.docs as Task[]).map((task) => actionItem(people, task, meetings)).filter((row): row is ActionItem => row !== null).sort(compareActionItems);
    }, [] as ActionItem[])
  ]);
  return { from, to, pitches, coverage, attention: work, milestones, carriedForward };
}

export async function meetingDetail(ctx: ScreenContext, id: number): Promise<MeetingDetail> {
  const [doc, people] = await Promise.all([readMeeting(ctx, id), names(ctx)]);
  const editor = atLeast(ctx.user, "editor");
  const attendee = isAttendee(ctx, doc);
  const [tasks, series, upcoming] = await Promise.all([
    ctx.req.payload.find({ collection: "tasks", where: { meeting: { equals: id } }, sort: "createdAt", depth: 0, pagination: false, ...asUser(ctx) }),
    ctx.req.payload.find({ collection: "meetings", where: { series: { exists: true } }, depth: 0, pagination: false, select: { series: true }, ...asUser(ctx) }),
    agenda(ctx, doc, people)
  ]);
  const own = new Map([[doc.id, doc as Pick<Meeting, "id" | "title" | "startAt">]]);
  return {
    ...summary(people, doc),
    notes: doc.notes ?? "",
    decisions: (doc.decisions ?? []).map((row) => ({ id: String(row.id), text: row.text, decidedAt: row.decidedAt ?? "", decidedBy: person(people, row.decidedBy) })),
    actionItems: (tasks.docs as Task[]).map((task) => actionItem(people, task, own)).filter((row): row is ActionItem => row !== null).sort(compareActionItems),
    agenda: upcoming,
    updatedAt: doc.updatedAt,
    can: { edit: editor, notes: editor || attendee, addItems: editor || attendee, assignOthers: editor },
    people: [...people.entries()].map(([key, name]) => ({ id: key, name })),
    seriesOptions: [...new Set(series.docs.map((row) => row.series).filter((key): key is string => Boolean(key)))].sort()
  };
}

function meetingData(ctx: ScreenContext, input: MeetingInput, editor: boolean): Record<string, unknown> {
  const data: Record<string, unknown> = {};
  if (editor) {
    if (input.title !== undefined) data.title = String(input.title);
    if (input.startAt !== undefined) data.startAt = instant(input.startAt, ctx.timeZone);
    if (input.endAt !== undefined) data.endAt = instant(input.endAt, ctx.timeZone);
    if (input.series !== undefined) data.series = seriesKey(input.series);
    if (input.location !== undefined) data.location = input.location ? String(input.location).trim().slice(0, 160) || null : null;
    if (input.status !== undefined) {
      if (!isMeetingStatus(input.status)) throw new APIError("Choose scheduled, held or cancelled.", 400);
      data.status = input.status;
    }
    if (input.attendeeIds !== undefined) {
      if (!Array.isArray(input.attendeeIds) || input.attendeeIds.length > MEETING_LIMITS.attendees) throw new APIError(`Choose at most ${MEETING_LIMITS.attendees} attendees.`, 400);
      data.attendees = input.attendeeIds.map(Number).filter((value) => Number.isSafeInteger(value) && value > 0);
    }
  }
  if (input.notes !== undefined) data.notes = String(input.notes).replace(/\r\n?/g, "\n").slice(0, MEETING_LIMITS.notes);
  return data;
}

export async function createMeeting(ctx: ScreenContext, input: MeetingInput): Promise<MeetingDetail> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can schedule meetings.", 403);
  const data = meetingData(ctx, input, true);
  if (!data.startAt) throw new APIError("Choose when the meeting starts.", 400);
  const created = await ctx.req.payload.create({ collection: "meetings", data: { status: "scheduled", attendees: [Number(ctx.user.id)], ...data } as never, ...asUser(ctx) });
  return meetingDetail(ctx, created.id);
}

/** Editors change anything; attendees keep the notes. A save from a stale copy is a 409, never an overwrite. */
export async function updateMeeting(ctx: ScreenContext, id: number, input: MeetingInput): Promise<MeetingDetail> {
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "meetings", id);
    const doc = await readMeeting(ctx, id);
    const editor = atLeast(ctx.user, "editor");
    if (!editor && !isAttendee(ctx, doc)) throw new APIError("Only the meeting's attendees and editors can change it.", 403);
    if (typeof input.expectedUpdatedAt === "string" && input.expectedUpdatedAt && Date.parse(input.expectedUpdatedAt) !== Date.parse(doc.updatedAt)) {
      throw new APIError("Someone else changed this meeting while you were editing. Reload to see their changes; yours are still on screen.", 409);
    }
    const data = meetingData(ctx, input, editor);
    if (Object.keys(data).length) await ctx.req.payload.update({ collection: "meetings", id, data: data as never, ...asUser(ctx) });
  });
  return meetingDetail(ctx, id);
}

export async function deleteMeeting(ctx: ScreenContext, id: number): Promise<void> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can remove meetings.", 403);
  await readMeeting(ctx, id);
  await ctx.req.payload.delete({ collection: "meetings", id, ...asUser(ctx) });
}

export async function addMeetingDecision(ctx: ScreenContext, id: number, text: unknown): Promise<MeetingDetail> {
  if (typeof text !== "string" || !text.trim()) throw new APIError("Write the decision down before recording it.", 400);
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "meetings", id);
    const doc = await readMeeting(ctx, id);
    if (!atLeast(ctx.user, "editor") && !isAttendee(ctx, doc)) throw new APIError("Only the meeting's attendees and editors can record its decisions.", 403);
    const rows = (doc.decisions ?? []).map((row) => ({ id: row.id, text: row.text, decidedBy: relationId(row.decidedBy), decidedAt: row.decidedAt }));
    await ctx.req.payload.update({ collection: "meetings", id, data: { decisions: [...rows, { text }] } as never, ...asUser(ctx) });
  });
  return meetingDetail(ctx, id);
}

/**
 * An action item is a newsroom task with `meeting` set: the task engine's own
 * rules apply (staff take items for themselves; editors assign anyone), and
 * it shows in Assignments and Home like any other task.
 */
export async function addActionItem(ctx: ScreenContext, id: number, input: ActionItemInput): Promise<MeetingDetail & { createdTaskId: number }> {
  const doc = await readMeeting(ctx, id);
  const editor = atLeast(ctx.user, "editor");
  if (!editor && !isAttendee(ctx, doc)) throw new APIError("Only the meeting's attendees and editors can add its action items.", 403);
  const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
  if (!title) throw new APIError("Name the action item.", 400);
  const assignee = input.assigneeId ? Number(input.assigneeId) : editor ? null : Number(ctx.user.id);
  if (!editor && assignee !== Number(ctx.user.id)) throw new APIError("Only editors can give an action item to someone else.", 403);
  const created = await ctx.req.payload.create({ collection: "tasks", data: { title, meeting: id, assignees: assignee ? [assignee] : [], due: instant(input.dueAt, ctx.timeZone), priority: "normal", state: "open" } as never, ...asUser(ctx) });
  return { ...await meetingDetail(ctx, id), createdTaskId: created.id };
}

/** The next meeting in a series: same name, place and attendees, a week later. */
export async function scheduleNext(ctx: ScreenContext, id: number): Promise<MeetingDetail> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors can schedule meetings.", 403);
  const doc = await readMeeting(ctx, id);
  const shift = (value: string | null | undefined) => (value ? new Date(Date.parse(value) + 7 * 86_400_000).toISOString() : null);
  const series = doc.series ?? seriesKey(doc.title);
  if (!doc.series && series) await ctx.req.payload.update({ collection: "meetings", id, data: { series } as never, ...asUser(ctx) });
  const created = await ctx.req.payload.create({
    collection: "meetings",
    data: { title: doc.title, startAt: shift(doc.startAt), endAt: shift(doc.endAt), series, location: doc.location ?? null, attendees: relationIds(doc.attendees).map(Number), status: "scheduled" } as never,
    ...asUser(ctx)
  });
  return meetingDetail(ctx, created.id);
}

