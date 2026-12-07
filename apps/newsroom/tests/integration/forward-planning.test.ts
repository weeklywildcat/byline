import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ScheduleResponse } from "@byline/newsroom-screens/workspace/workspace-types";
import type { ForwardPlanningPayload, PlannedEventDetail } from "../../src/forward-planning/model";
import { feedResponse } from "../../src/forward-planning/feeds";
import { newsroomEndpoints } from "../../src/newsroom/endpoints";
import type { User } from "../../src/payload-types";

/**
 * Forward planning against real PostgreSQL (docs/newsroom-coordination.md#phase-2):
 * who may plan and change coverage, event changes, the Calendar's feed, and
 * private iCalendar feeds.
 */
let payload: Payload;
const accounts: Record<string, User> = {};
const people: Record<string, number> = {};
let story = 0;
let otherStory = 0;
let homecoming = 0;
let board = 0;

const day = (offset: number, hour = 12) => { const at = new Date(Date.now() + offset * 86_400_000); at.setUTCHours(hour, 0, 0, 0); return at.toISOString(); };
const localDay = (offset: number) => day(offset).slice(0, 10);

async function account(key: string, role: User["role"]) {
  people[key] = (await payload.create({ collection: "people", data: { name: `${key} Person`, slug: `fp-${key}`, status: "active" } })).id;
  const user = await payload.create({ collection: "users", data: { email: `fp-${key}@example.test`, password: `pw-${key}-123456`, name: key[0]!.toUpperCase() + key.slice(1), role, enabled: true, linkedPerson: people[key] } });
  accounts[key] = { ...user, collection: "users" } as User;
}
const reqAs = (key: string) => createLocalReq({ user: accounts[key] }, payload);

async function call<T = Record<string, unknown>>(method: string, path: string, key: string, options: { data?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
  const endpoint = newsroomEndpoints.find((candidate) => candidate.method === method && candidate.path === path)!;
  const req = await reqAs(key);
  Object.assign(req, { routeParams: options.params ?? {}, data: options.data, searchParams: new URLSearchParams(options.query ?? {}) });
  const response = (await endpoint.handler(req)) as Response;
  return { status: response.status, body: (await response.json()) as T };
}
const plans = (key: string) => call<ForwardPlanningPayload>("get", "/byline/forward-planning", key, { query: { days: "30" } });
const detail = (key: string, planKey: string) => call<PlannedEventDetail>("get", "/byline/event-plans/:key", key, { params: { key: planKey } });
const create = (key: string, data: Record<string, unknown>) => call<PlannedEventDetail>("post", "/byline/event-plans", key, { data });
const update = (key: string, id: number, data: Record<string, unknown>) => call<PlannedEventDetail>("patch", "/byline/event-plans/:id", key, { params: { id: String(id) }, data });
const event = async (title: string, startAt: string, extra: Record<string, unknown> = {}) =>
  (await payload.create({ collection: "events", data: { title, slug: title.toLowerCase().replace(/\W+/g, "-"), startAt, eventStatus: "scheduled", _status: "published", ...extra } as never, overrideAccess: true })).id;

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `${url.pathname}_forward_planning`;
  process.env.DATABASE_URL = url.toString();
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  // Byline refuses to disable the last enabled administrator.
  await account("admin", "administrator");
  await account("editor", "editor");
  await account("lead", "staff");
  await account("staff", "staff");
  const section = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  story = (await payload.create({ collection: "stories", draft: true, data: { headline: "Homecoming preview", section, contributors: [people.lead] }, overrideAccess: true, context: { bylineSystem: true } })).id;
  otherStory = (await payload.create({ collection: "stories", draft: true, data: { headline: "Unrelated story", section, contributors: [people.staff] }, overrideAccess: true, context: { bylineSystem: true } })).id;
  homecoming = await event("Homecoming game", day(4, 23));
  board = await event("School board meeting", day(3, 22));
  await event("Draft event nobody should see", day(5), { _status: "draft" });
}, 300_000);

afterAll(async () => {
  await payload?.db?.destroy?.();
});

describe("event plans", () => {
  let plan = 0;

  it("lets editors plan an event, once", async () => {
    const created = await create("editor", { eventId: homecoming, decision: "cover", leadId: accounts.lead.id, outputs: [{ kind: "preview", storyId: story }, { kind: "photos", note: "Sideline pass" }] });
    expect(created.status).toBe(200);
    plan = created.body.planId!;
    expect(created.body).toMatchObject({ key: `plan-${plan}`, title: "Homecoming game", decision: "cover", lead: { id: accounts.lead.id }, private: false });
    expect(created.body.outputs.map((output) => [output.kind, output.storyTitle])).toEqual([["preview", "Homecoming preview"], ["photos", null]]);
    expect((await create("editor", { eventId: homecoming })).status).toBe(409);
  });

  it("keeps staff from planning, and shows them the newsroom's plans", async () => {
    expect((await create("staff", { eventId: board })).status).toBe(403);
    const list = (await plans("staff")).body;
    expect(list.items.map((item) => item.title)).toEqual(expect.arrayContaining(["Homecoming game", "School board meeting"]));
    expect(list.items.map((item) => item.title)).not.toContain("Draft event nobody should see");
    expect(list.canPlan).toBe(false);
    expect(list.people).toEqual([]);
    expect((await plans("editor")).body.people.map((person) => person.id)).toContain(accounts.lead.id);
  });

  it("lets the lead change notes and outputs but not the decision; other staff change nothing", async () => {
    const before = (await detail("lead", `plan-${plan}`)).body;
    const saved = await update("lead", plan, { decision: "skip", leadId: accounts.staff.id, notes: "Press box at 6", outputs: [{ kind: "recap" }], expectedUpdatedAt: before.updatedAt });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ decision: "cover", lead: { id: accounts.lead.id }, notes: "Press box at 6" });
    expect(saved.body.outputs.map((output) => output.kind)).toEqual(["recap"]);
    expect((await update("staff", plan, { notes: "Hijack" })).status).toBe(403);
  });

  it("refuses a save made from an out-of-date copy", async () => {
    const stale = await update("editor", plan, { notes: "Old copy", expectedUpdatedAt: "2000-01-01T00:00:00.000Z" });
    expect(stale.status).toBe(409);
  });

  it("needs a title and start for a private event and reads picker times in the newsroom timezone", async () => {
    expect((await create("editor", { title: "  ", startAt: "2026-12-20T16:00" })).status).toBe(400);
    const date = localDay(6);
    const created = await create("editor", { title: "Closed scrimmage", startAt: `${date}T16:00`, endAt: `${date}T18:00`, decision: "cover" });
    expect(created.status).toBe(200);
    expect(created.body.private).toBe(true);
    expect(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hour12: false }).format(new Date(created.body.startAt))).toBe("16");
    const row = await payload.findByID({ collection: "event-plans", id: created.body.planId!, overrideAccess: true });
    expect(row.event ?? null).toBeNull();
    // Private plans never become public events.
    expect((await payload.find({ collection: "events", where: { title: { equals: "Closed scrimmage" } }, overrideAccess: true })).totalDocs).toBe(0);
  });
});

describe("event changes", () => {
  let plan = 0;
  let appointment = 0;

  beforeAll(async () => {
    plan = (await create("editor", { eventId: board, decision: "cover", leadId: accounts.lead.id, outputs: [{ kind: "recap", storyId: story }] })).body.planId!;
    const original = (await payload.findByID({ collection: "events", id: board, overrideAccess: true })).startAt;
    appointment = (await payload.create({ collection: "appointments", data: { story, title: "Cover the vote", scheduleMode: "exact", status: "confirmed", startAt: original, endAt: new Date(Date.parse(original) + 7_200_000).toISOString(), assignees: [accounts.lead.id] }, overrideAccess: true, context: { bylineSystem: true } } as never)).id;
    await payload.update({ collection: "events", id: board, data: { startAt: day(6, 22) }, overrideAccess: true });
  });

  it("flags a moved event and lists the appointments planned for the old day", async () => {
    // Read as the lead: appointments are only listed to people who can see them.
    const moved = (await detail("lead", `plan-${plan}`)).body;
    expect((await detail("staff", `plan-${plan}`)).body.affectedAppointments).toEqual([]);
    expect(moved.change).toMatchObject({ moved: true, cancelled: false });
    expect(moved.affectedAppointments.map((row) => row.id)).toEqual([appointment]);
    // The appointment itself is never moved for anyone.
    const row = await payload.findByID({ collection: "appointments", id: appointment, overrideAccess: true });
    expect(row.status).toBe("confirmed");
  });

  it("lets only editors acknowledge it, and then stops flagging it", async () => {
    const path = "/byline/event-plans/:id/acknowledge-change";
    expect((await call("post", path, "lead", { params: { id: String(plan) } })).status).toBe(403);
    expect((await call<PlannedEventDetail>("post", path, "editor", { params: { id: String(plan) } })).body.change).toBeNull();
  });

  it("flags a cancellation", async () => {
    await payload.update({ collection: "events", id: board, data: { eventStatus: "canceled" }, overrideAccess: true });
    const cancelled = (await detail("editor", `plan-${plan}`)).body;
    expect(cancelled).toMatchObject({ cancelled: true, change: { cancelled: true } });
    expect((await plans("editor")).body.counts.changed).toBeGreaterThanOrEqual(1);
  });
});

describe("the Calendar feed", () => {
  it("carries planned events and distribution work this reader can open", async () => {
    await payload.create({ collection: "distribution-items", data: { story, destination: "instagram", state: "planned", plannedFor: day(2), owner: accounts.lead.id }, overrideAccess: true } as never);
    await payload.create({ collection: "distribution-items", data: { story: otherStory, destination: "instagram", state: "planned", plannedFor: day(2) }, overrideAccess: true } as never);
    const feed = await call<ScheduleResponse>("get", "/byline/schedule", "lead", { query: { from: localDay(-1), to: localDay(20) } });
    expect(feed.status).toBe(200);
    expect(feed.body.plannedEvents?.map((item) => item.title)).toEqual(expect.arrayContaining(["Homecoming game", "Closed scrimmage"]));
    expect(feed.body.distribution?.map((item) => item.storyTitle)).toEqual(["Homecoming preview"]);
  });
});

describe("private calendar feeds", () => {
  const tokenOf = (path: string) => path.split("/").pop()!;
  const read = (token: string) => feedResponse(payload, token);

  it("serves the person's own commitments, titles and times only, without a session", async () => {
    await payload.create({ collection: "tasks", data: { story, title: "Lead's own task", assignees: [accounts.lead.id], due: day(2) }, overrideAccess: true, context: { bylineSystem: true } } as never);
    await payload.create({ collection: "tasks", data: { story: otherStory, title: "Somebody else's task", assignees: [accounts.staff.id], due: day(2) }, overrideAccess: true, context: { bylineSystem: true } } as never);
    const made = await call<{ path: string; active: boolean }>("post", "/byline/calendar-feed", "lead");
    expect(made.body.active).toBe(true);
    const response = await read(tokenOf(made.body.path));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/calendar");
    const body = await response.text();
    expect(body).toContain("SUMMARY:Due: Lead's own task");
    expect(body).toContain("SUMMARY:Covering: Homecoming game");
    expect(body).not.toContain("Somebody else");
    expect(body).not.toContain("Press box");
    expect(body).not.toMatch(/LOCATION|DESCRIPTION/);
    // Only a hash is stored.
    const stored = await payload.find({ collection: "calendar-feeds", where: { user: { equals: accounts.lead.id } }, overrideAccess: true });
    expect(stored.docs[0]!.tokenHash).not.toContain(tokenOf(made.body.path));
  });

  it("stops the old link when a new one is made, and every link when it is turned off", async () => {
    const first = tokenOf((await call<{ path: string }>("post", "/byline/calendar-feed", "staff")).body.path);
    const second = tokenOf((await call<{ path: string }>("post", "/byline/calendar-feed", "staff")).body.path);
    expect((await read(first)).status).toBe(404);
    expect((await read(second)).status).toBe(200);
    await call("delete", "/byline/calendar-feed", "staff");
    expect((await read(second)).status).toBe(404);
    expect((await read("not-a-token")).status).toBe(404);
  });

  it("stops serving a disabled account", async () => {
    const token = tokenOf((await call<{ path: string }>("post", "/byline/calendar-feed", "editor")).body.path);
    await payload.update({ collection: "users", id: accounts.editor.id, data: { enabled: false }, overrideAccess: true });
    expect((await read(token)).status).toBe(404);
    await payload.update({ collection: "users", id: accounts.editor.id, data: { enabled: true }, overrideAccess: true });
  });

  it("is closed to the REST API", async () => {
    await expect(payload.find({ collection: "calendar-feeds", overrideAccess: false, req: await reqAs("admin") })).rejects.toThrow(/not allowed/);
  });
});
