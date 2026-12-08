import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScheduleResponse } from "@byline/newsroom-screens/workspace/workspace-types";
import { feedResponse } from "../../src/forward-planning/feeds";
import type { MeetingDetail } from "../../src/meetings/model";
import { newsroomEndpoints } from "../../src/newsroom/endpoints";
import type { User } from "../../src/payload-types";

/**
 * Meetings against real PostgreSQL (docs/newsroom-coordination.md#phase-3):
 * who may schedule, keep notes and record decisions, action items as ordinary
 * tasks, the live agenda, carrying open items forward through a series, and
 * meetings on the Calendar and in private calendar feeds.
 */
let payload: Payload;
const accounts: Record<string, User> = {};
let meeting = 0;
let pitchStory = 0;

async function account(key: string, role: User["role"]) {
  const user = await payload.create({ collection: "users", data: { email: `mt-${key}@example.test`, password: `pw-${key}-123456`, name: key[0]!.toUpperCase() + key.slice(1), role, enabled: true } });
  accounts[key] = { ...user, collection: "users" } as User;
}
const reqAs = (key: string) => createLocalReq({ user: accounts[key] }, payload);

async function call<T = Record<string, unknown>>(method: string, path: string, key: string, options: { data?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
  const endpoint = newsroomEndpoints.find((candidate) => candidate.method === method && candidate.path === path)!;
  expect(endpoint, `${method} ${path}`).toBeTruthy();
  const req = await reqAs(key);
  Object.assign(req, { routeParams: options.params ?? {}, data: options.data, searchParams: new URLSearchParams(options.query ?? {}) });
  const response = (await endpoint.handler(req)) as Response;
  const text = await response.text();
  return { status: response.status, body: (text ? JSON.parse(text) : null) as T };
}
const day = (offset: number, hour = 18) => { const at = new Date(Date.now() + offset * 86_400_000); at.setUTCHours(hour, 0, 0, 0); return at.toISOString(); };
const params = (id = meeting) => ({ id: String(id) });
const detail = (key: string, id = meeting) => call<MeetingDetail>("get", "/byline/meetings/:id", key, { params: params(id) });
const update = (key: string, data: Record<string, unknown>, id = meeting) => call<MeetingDetail>("patch", "/byline/meetings/:id", key, { params: params(id), data });
const addItem = (key: string, data: Record<string, unknown>, id = meeting) => call<MeetingDetail>("post", "/byline/meetings/:id/action-items", key, { params: params(id), data });
const decide = (key: string, text: unknown, id = meeting) => call<MeetingDetail>("post", "/byline/meetings/:id/decisions", key, { params: params(id), data: { text } });

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `${url.pathname}_meetings`;
  process.env.DATABASE_URL = url.toString();
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  await account("editor", "editor");
  await account("lead", "staff");
  await account("outsider", "staff");
  const system = { overrideAccess: true as const, context: { bylineSystem: true } };
  const section = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  pitchStory = (await payload.create({ collection: "stories", draft: true, data: { headline: "Cafeteria prices pitch", section }, ...system })).id;
  const plan = (await payload.find({ collection: "story-plans", where: { story: { equals: pitchStory } }, limit: 1, overrideAccess: true })).docs[0]!;
  await payload.update({ collection: "story-plans", id: plan.id, data: { workflow: "pitch" } as never, ...system });
  // Overdue work the editor can see, for the agenda's attention list.
  await payload.create({ collection: "tasks", data: { title: "Overdue photo request", assignees: [accounts.editor.id], due: day(-3) }, ...system } as never);
}, 300_000);

afterAll(async () => {
  await payload?.db?.destroy?.();
});

describe("scheduling", () => {
  it("lets editors schedule a meeting and makes them its first attendee", async () => {
    const created = await call<MeetingDetail>("post", "/byline/meetings", "editor", { data: { title: "  Weekly   budget ", startAt: day(1), endAt: day(1, 19), series: "Weekly Budget", location: "Room 214" } });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ title: "Weekly budget", series: "weekly-budget", location: "Room 214", status: "scheduled", attendees: [{ id: accounts.editor.id }] });
    expect(created.body.can).toEqual({ edit: true, notes: true, addItems: true, assignOthers: true });
    meeting = created.body.id;
    expect((await update("editor", { attendeeIds: [accounts.editor.id, accounts.lead.id] })).body.attendees.map((p) => p.id)).toEqual([accounts.editor.id, accounts.lead.id]);
  });

  it("refuses staff, a missing start and an end before the start", async () => {
    expect((await call("post", "/byline/meetings", "lead", { data: { title: "Mine", startAt: day(2) } })).status).toBe(403);
    expect((await call("post", "/byline/meetings", "editor", { data: { title: "No time" } })).status).toBe(400);
    expect((await call("post", "/byline/meetings", "editor", { data: { title: "Backwards", startAt: day(2, 18), endAt: day(2, 17) } })).status).toBe(400);
  });

  it("reads a naive local time as newsroom time", async () => {
    const created = await call<MeetingDetail>("post", "/byline/meetings", "editor", { data: { title: "Local time", startAt: "2027-01-12T15:30" } });
    expect(created.status).toBe(200);
    expect(created.body.startAt).not.toBe("2027-01-12T15:30:00.000Z");
    expect(new Date(created.body.startAt).getUTCMinutes()).toBe(30);
    expect((await call("delete", "/byline/meetings/:id", "editor", { params: params(created.body.id) })).status).toBe(204);
  });
});

describe("notes and changes", () => {
  it("lets an attendee keep the notes but nothing else, and refuses everyone else", async () => {
    const before = (await detail("lead")).body;
    expect(before.can).toEqual({ edit: false, notes: true, addItems: true, assignOthers: false });
    const saved = await update("lead", { notes: "Budget runs long.\r\nCut the sports brief.", title: "Renamed by staff", expectedUpdatedAt: before.updatedAt });
    expect(saved.status).toBe(200);
    expect(saved.body.notes).toBe("Budget runs long.\nCut the sports brief.");
    expect(saved.body.title).toBe("Weekly budget");
    expect((await update("outsider", { notes: "Not mine" })).status).toBe(403);
    // Anyone in the newsroom can read a meeting.
    const read = await detail("outsider");
    expect(read.status).toBe(200);
    expect(read.body.can).toEqual({ edit: false, notes: false, addItems: false, assignOthers: false });
  });

  it("refuses a save from a stale copy instead of overwriting it", async () => {
    const stale = (await detail("lead")).body.updatedAt;
    await update("editor", { location: "Library" });
    const late = await update("lead", { notes: "Overwrites the editor?", expectedUpdatedAt: stale });
    expect(late.status).toBe(409);
    expect((await detail("lead")).body.notes).toBe("Budget runs long.\nCut the sports brief.");
  });

  it("refuses a bad status", async () => {
    expect((await update("editor", { status: "postponed" })).status).toBe(400);
  });
});

describe("decisions", () => {
  it("appends decisions from attendees, stamped by the server, and refuses others", async () => {
    expect((await decide("lead", "  ")).status).toBe(400);
    const first = await decide("lead", "Run the cafeteria story on the front.");
    expect(first.status).toBe(200);
    expect(first.body.decisions).toMatchObject([{ text: "Run the cafeteria story on the front.", decidedBy: { id: accounts.lead.id } }]);
    expect(first.body.decisions[0]!.decidedAt).toBeTruthy();
    await decide("editor", "Hold the sports brief a week.");
    expect((await detail("editor")).body.decisions.map((row) => row.text)).toEqual(["Run the cafeteria story on the front.", "Hold the sports brief a week."]);
    expect((await decide("outsider", "Sneak one in")).status).toBe(403);
  });

  it("can't rewrite or remove an earlier decision, even directly", async () => {
    const doc = await payload.findByID({ collection: "meetings", id: meeting, depth: 0, overrideAccess: true });
    const rows = doc.decisions!.map((row) => ({ id: row.id, text: row.text }));
    await expect(payload.update({ collection: "meetings", id: meeting, data: { decisions: [{ ...rows[0]!, text: "Changed" }, rows[1]!] } as never, req: await reqAs("editor"), overrideAccess: false })).rejects.toThrow(/can't be changed/);
    await expect(payload.update({ collection: "meetings", id: meeting, data: { decisions: [rows[1]!] } as never, req: await reqAs("editor"), overrideAccess: false })).rejects.toThrow(/can't be changed/);
  });
});

describe("action items", () => {
  it("makes action items ordinary tasks; staff take them for themselves only", async () => {
    const mine = await addItem("lead", { title: "Call the cafeteria manager", dueAt: day(3) });
    expect(mine.status).toBe(200);
    expect(mine.body.actionItems).toMatchObject([{ title: "Call the cafeteria manager", assignee: { id: accounts.lead.id }, done: false, meeting: { id: meeting } }]);
    expect(mine.body.actionItems[0]!.path).toMatch(/\?item=task-\d+$/);
    expect((await addItem("lead", { title: "Editor does it", assigneeId: accounts.editor.id })).status).toBe(403);
    expect((await addItem("outsider", { title: "Not invited" })).status).toBe(403);
    expect((await addItem("editor", { title: "  " })).status).toBe(400);
    const given = await addItem("editor", { title: "Book the photographer", assigneeId: accounts.lead.id });
    expect(given.body.actionItems.map((item) => item.title)).toEqual(["Call the cafeteria manager", "Book the photographer"]);
    // The task shows up in the assignee's Assignments like any other task.
    const assignments = await call<{ assignments: { title: string }[] }>("get", "/byline/assignments", "lead");
    expect(assignments.body.assignments.map((row) => row.title)).toEqual(expect.arrayContaining(["Call the cafeteria manager", "Book the photographer"]));
  });

  it("won't let a non-attendee file a task against a meeting directly", async () => {
    await expect(payload.create({ collection: "tasks", data: { title: "Sideways", meeting, assignees: [accounts.outsider.id] } as never, req: await reqAs("outsider"), overrideAccess: false })).rejects.toThrow(/attendees and editors/);
  });
});

describe("the agenda", () => {
  it("reads pitches and overdue work live, as the reader", async () => {
    const editorView = (await detail("editor")).body.agenda;
    expect(editorView.pitches.map((item) => item.title)).toContain("Cafeteria prices pitch");
    expect(editorView.attention).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Overdue photo request", tone: "overdue" })]));
    // The lead can't see the editor's task, so it isn't on their agenda.
    expect((await detail("lead")).body.agenda.attention.map((item) => item.title)).not.toContain("Overdue photo request");
  });

  it("schedules next week's meeting in the series and carries open action items forward", async () => {
    const done = (await detail("editor")).body.actionItems.find((item) => item.title === "Book the photographer")!;
    await payload.update({ collection: "tasks", id: done.id, data: { state: "completed" }, overrideAccess: true, context: { bylineSystem: true } });
    const next = await call<MeetingDetail>("post", "/byline/meetings/:id/next", "editor", { params: params() });
    expect(next.status).toBe(200);
    expect(next.body).toMatchObject({ title: "Weekly budget", series: "weekly-budget", location: "Library", status: "scheduled", notes: "", decisions: [], actionItems: [] });
    expect(Date.parse(next.body.startAt) - Date.parse(day(1))).toBe(7 * 86_400_000);
    expect(next.body.attendees.map((p) => p.id)).toEqual([accounts.editor.id, accounts.lead.id]);
    expect(next.body.agenda.carriedForward.map((item) => [item.title, item.meeting.id])).toEqual([["Call the cafeteria manager", meeting]]);
    expect((await call("post", "/byline/meetings/:id/next", "lead", { params: params() })).status).toBe(403);
    // A meeting outside the series carries nothing.
    const other = await call<MeetingDetail>("post", "/byline/meetings", "editor", { data: { title: "Photo desk", startAt: day(9) } });
    expect(other.body.agenda.carriedForward).toEqual([]);
  });
});

describe("the Calendar and calendar feeds", () => {
  it("puts meetings on the newsroom Calendar, but not on a Project's", async () => {
    const feed = await call<ScheduleResponse>("get", "/byline/schedule", "outsider", { query: { from: day(-1).slice(0, 10), to: day(20).slice(0, 10) } });
    expect(feed.status).toBe(200);
    const budget = feed.body.meetings!.filter((row) => row.title === "Weekly budget");
    expect(budget).toHaveLength(2);
    expect(budget[0]!.attendeeIds).toEqual([accounts.editor.id, accounts.lead.id]);
    expect(JSON.stringify(feed.body.meetings)).not.toContain("Budget runs long");
  });

  it("puts the meetings a person attends in their private feed, titles and times only", async () => {
    const made = await call<{ path: string }>("post", "/byline/calendar-feed", "lead");
    const body = await (await feedResponse(payload, made.body.path.split("/").pop()!)).text();
    expect(body).toContain("SUMMARY:Weekly budget");
    expect(body).toContain(`UID:meeting-${meeting}`);
    expect(body).not.toContain("Photo desk");
    expect(body).not.toContain("Library");
    expect(body).not.toContain("Budget runs long");
  });
});

describe("removing a meeting", () => {
  it("keeps its action items as ordinary tasks, and only editors can remove", async () => {
    expect((await call("delete", "/byline/meetings/:id", "lead", { params: params() })).status).toBe(403);
    const items = (await detail("editor")).body.actionItems.map((item) => item.id);
    expect((await call("delete", "/byline/meetings/:id", "editor", { params: params() })).status).toBe(204);
    expect((await detail("editor")).status).toBe(404);
    for (const id of items) {
      const task = await payload.findByID({ collection: "tasks", id, depth: 0, overrideAccess: true });
      expect(task.meeting ?? null).toBeNull();
    }
  });
});
