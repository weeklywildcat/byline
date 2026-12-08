import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Collection, CollectionDetail } from "@byline/newsroom-screens/collections/collection-model";
import { newsroomEndpoints } from "../../src/newsroom/endpoints";
import type { User } from "../../src/payload-types";

/**
 * Projects against real PostgreSQL (docs/newsroom-coordination.md#phase-3):
 * the operations type, milestones, the append-only decision log, and the
 * Activity built from a Project's records and its stories' activity.
 */
let payload: Payload;
const accounts: Record<string, User> = {};
const people: Record<string, number> = {};
let project = 0;
let storyA = 0;
let storyB = 0;

async function account(key: string, role: User["role"]) {
  people[key] = (await payload.create({ collection: "people", data: { name: `${key} Person`, slug: `pr-${key}`, status: "active" } })).id;
  const user = await payload.create({ collection: "users", data: { email: `pr-${key}@example.test`, password: `pw-${key}-123456`, name: key[0]!.toUpperCase() + key.slice(1), role, enabled: true, linkedPerson: people[key] } });
  accounts[key] = { ...user, collection: "users" } as User;
}
const reqAs = (key: string) => createLocalReq({ user: accounts[key] }, payload);

async function call<T = Record<string, unknown>>(method: string, path: string, key: string, options: { data?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
  const endpoint = newsroomEndpoints.find((candidate) => candidate.method === method && candidate.path === path)!;
  expect(endpoint, `${method} ${path}`).toBeTruthy();
  const req = await reqAs(key);
  Object.assign(req, { routeParams: options.params ?? {}, data: options.data, searchParams: new URLSearchParams(options.query ?? {}) });
  const response = (await endpoint.handler(req)) as Response;
  return { status: response.status, body: (await response.json()) as T };
}
const id = () => ({ id: String(project) });
const detail = (key: string) => call<CollectionDetail>("get", "/byline/collections/:id", key, { params: id() });
const addMilestone = (key: string, data: Record<string, unknown>) => call<CollectionDetail>("post", "/byline/collections/:id/milestones", key, { params: id(), data });
const changeMilestone = (key: string, milestoneId: string, data: Record<string, unknown>) => call<CollectionDetail>("patch", "/byline/collections/:id/milestones/:milestoneId", key, { params: { ...id(), milestoneId }, data });
const decide = (key: string, text: unknown) => call<CollectionDetail>("post", "/byline/collections/:id/decisions", key, { params: id(), data: { text } });

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `${url.pathname}_projects`;
  process.env.DATABASE_URL = url.toString();
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  await account("editor", "editor");
  await account("lead", "staff");
  await account("member", "staff");
  await account("outsider", "staff");
  const section = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  const system = { overrideAccess: true as const, context: { bylineSystem: true } };
  storyA = (await payload.create({ collection: "stories", draft: true, data: { headline: "Recruiting fair recap", section, contributors: [people.lead] }, ...system })).id;
  storyB = (await payload.create({ collection: "stories", draft: true, data: { headline: "Editors-only budget memo", section }, ...system })).id;
}, 300_000);

afterAll(async () => {
  await payload?.db?.destroy?.();
});

describe("projects", () => {
  it("creates a newsroom operations Project and adds its team and stories", async () => {
    const created = await call<Collection>("post", "/byline/collections", "editor", { data: { name: "Spring recruitment", type: "operations", leadId: accounts.lead.id } });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ name: "Spring recruitment", type: "operations", lead: { id: accounts.lead.id } });
    project = created.body.id;
    expect((await call("post", "/byline/collections/:id/members", "editor", { params: id(), data: { userId: accounts.member.id } })).status).toBe(200);
    for (const storyId of [storyA, storyB]) expect((await call("post", "/byline/collections/:id/stories", "editor", { params: id(), data: { storyId } })).status).toBe(200);
    expect((await call("post", "/byline/collections", "editor", { data: { name: "Bad type", type: "secret" } })).status).toBe(400);
  });
});

describe("milestones", () => {
  let first = "";

  it("lets the team add milestones, in day order, and refuses bad ones", async () => {
    const added = await addMilestone("member", { label: "Posters up", day: "2027-01-20" });
    expect(added.status).toBe(200);
    const earlier = await addMilestone("lead", { label: "Info session booked", day: "2027-01-10" });
    expect(earlier.body.milestones!.map((m) => [m.label, m.day, m.done])).toEqual([["Info session booked", "2027-01-10", false], ["Posters up", "2027-01-20", false]]);
    first = earlier.body.milestones![0]!.id;
    expect(first).toMatch(/^[a-f0-9]{24}$/);
    expect((await addMilestone("lead", { label: "", day: "2027-01-10" })).status).toBe(400);
    expect((await addMilestone("lead", { label: "Bad day", day: "2027-02-30" })).status).toBe(400);
    expect((await addMilestone("lead", { label: "No day" })).status).toBe(400);
  });

  it("keeps people outside the Project from changing milestones", async () => {
    expect((await addMilestone("outsider", { label: "Sneaky", day: "2027-01-12" })).status).toBe(403);
    expect((await changeMilestone("outsider", first, { done: true })).status).toBe(403);
    const read = await detail("outsider");
    expect(read.status).toBe(200);
    expect(read.body.milestones).toHaveLength(2);
  });

  it("records who reached a milestone and when, once, and clears it when un-ticked", async () => {
    const reached = await changeMilestone("member", first, { done: true });
    expect(reached.status).toBe(200);
    const row = reached.body.milestones!.find((m) => m.id === first)!;
    expect(row).toMatchObject({ done: true, doneBy: { id: accounts.member.id } });
    expect(row.doneAt).toBeTruthy();
    // Ticking it again (or renaming it) doesn't change who reached it.
    const renamed = await changeMilestone("lead", first, { label: "Info session booked (gym)", done: true });
    expect(renamed.body.milestones!.find((m) => m.id === first)).toMatchObject({ label: "Info session booked (gym)", doneBy: { id: accounts.member.id }, doneAt: row.doneAt });
    const cleared = await changeMilestone("lead", first, { done: false });
    expect(cleared.body.milestones!.find((m) => m.id === first)).toMatchObject({ done: false, doneAt: null, doneBy: null });
    expect((await changeMilestone("lead", "0123456789abcdef01234567", { done: true })).status).toBe(404);
    expect((await changeMilestone("lead", "not-an-id", { done: true })).status).toBe(404);
    await changeMilestone("member", first, { done: true });
  });

  it("lands two people's changes made at the same time", async () => {
    const before = (await detail("lead")).body.milestones!;
    const second = before.find((m) => m.id !== first)!.id;
    const [a, b] = await Promise.all([
      changeMilestone("lead", second, { done: true }),
      addMilestone("member", { label: "Applications close", day: "2027-02-01" })
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const after = (await detail("editor")).body.milestones!;
    expect(after.map((m) => m.label)).toEqual(["Info session booked (gym)", "Posters up", "Applications close"]);
    expect(after.find((m) => m.id === second)?.done).toBe(true);
  });

  it("removes a milestone", async () => {
    const last = (await detail("lead")).body.milestones!.at(-1)!;
    const removed = await call<CollectionDetail>("delete", "/byline/collections/:id/milestones/:milestoneId", "lead", { params: { ...id(), milestoneId: last.id } });
    expect(removed.status).toBe(200);
    expect(removed.body.milestones!.map((m) => m.id)).not.toContain(last.id);
  });
});

describe("decisions", () => {
  it("appends a decision with the server's author and time", async () => {
    expect((await decide("member", "  ")).status).toBe(400);
    const first = await decide("member", "Hold the info session in the gym, not the library.");
    expect(first.status).toBe(200);
    expect(first.body.decisions).toEqual([expect.objectContaining({ text: "Hold the info session in the gym, not the library.", decidedBy: expect.objectContaining({ id: accounts.member.id }) })]);
    const second = await decide("lead", "Drop the flyer budget; post on the school app instead.");
    expect(second.body.decisions!.map((d) => d.text)).toEqual(["Hold the info session in the gym, not the library.", "Drop the flyer budget; post on the school app instead."]);
    expect((await decide("outsider", "Cancel it all")).status).toBe(403);
  });

  it("never lets anyone edit or remove an earlier decision, even through Payload", async () => {
    const doc = await payload.findByID({ collection: "collections", id: project, depth: 0, overrideAccess: true });
    const rows = doc.decisions!;
    const req = await reqAs("editor");
    await expect(payload.update({ collection: "collections", id: project, data: { decisions: [{ ...rows[0], text: "Rewritten history" }, rows[1]] } as never, req, overrideAccess: false })).rejects.toThrow(/can't be changed or removed/);
    await expect(payload.update({ collection: "collections", id: project, data: { decisions: [rows[1]] } as never, req, overrideAccess: false })).rejects.toThrow(/can't be changed or removed/);
    // A client can't forge who decided, or when.
    await payload.update({ collection: "collections", id: project, data: { decisions: [...rows, { text: "Forged", decidedBy: accounts.outsider.id, decidedAt: "2020-01-01T00:00:00.000Z" }] } as never, req, overrideAccess: false });
    const after = await payload.findByID({ collection: "collections", id: project, depth: 0, overrideAccess: true });
    const forged = after.decisions!.at(-1)!;
    expect(forged.text).toBe("Forged");
    expect(forged.decidedBy).toBe(accounts.editor.id);
    expect(forged.decidedAt).not.toBe("2020-01-01T00:00:00.000Z");
    expect(after.decisions!.slice(0, 2).map((row) => row.text)).toEqual(rows.map((row) => row.text));
  });
});

describe("activity", () => {
  it("shows the Project's tasks, milestones, decisions and its stories' activity, newest first", async () => {
    await payload.create({ collection: "tasks", data: { collection: project, title: "Book the gym", assignees: [accounts.lead.id] }, req: await reqAs("lead"), overrideAccess: false } as never);
    const read = await detail("editor");
    const activity = read.body.activity!;
    const described = activity.map((item) => `${item.action}: ${item.detail ?? item.subject?.label}`);
    expect(described).toEqual(expect.arrayContaining([
      "project-task-created: Book the gym",
      "milestone-reached: Info session booked (gym)",
      "decision-recorded: Hold the info session in the gym, not the library.",
      "story-created: " + activity.find((item) => item.subject?.id === storyA && item.action === "story-created")?.subject?.label
    ]));
    expect(activity.find((item) => item.detail === "Book the gym")).toMatchObject({ actor: { id: accounts.lead.id }, attribution: { origin: "direct", application: null } });
    expect(activity.map((item) => item.occurredAt)).toEqual([...activity.map((item) => item.occurredAt)].sort().reverse());
    const stories = activity.filter((item) => item.subject?.kind === "story").map((item) => item.subject!.id);
    expect(stories).toEqual(expect.arrayContaining([storyA, storyB]));
  });

  it("leaves out activity on stories the reader can't see", async () => {
    const read = await detail("outsider");
    expect(read.status).toBe(200);
    expect(read.body.activity!.some((item) => item.subject?.kind === "story" && item.subject.id === storyB)).toBe(false);
    expect(JSON.stringify(read.body.activity)).not.toContain("Editors-only budget memo");
  });
});
