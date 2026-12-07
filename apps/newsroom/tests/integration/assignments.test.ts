import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Assignment, AssignmentsPayload } from "../../src/assignments/model";
import { newsroomEndpoints } from "../../src/newsroom/endpoints";
import { inbox } from "../../src/newsroom/notifications";
import { screenContext } from "../../src/newsroom/screen-models";
import type { HomeBootstrap } from "@byline/newsroom-screens/home/newsroom-model";
import type { User } from "../../src/payload-types";

/**
 * Assignments against real PostgreSQL (docs/newsroom-coordination.md):
 * newsroom tasks and who may see and change them, acknowledgment and blocked
 * state on the owning records, the read model's visibility, per-item bulk
 * actions, task assignment notifications and Home's newsroom block.
 */
let payload: Payload;
const accounts: Record<string, User> = {};
const people: Record<string, number> = {};
let story = 0;
let otherStory = 0;
let section = 0;

async function account(key: string, role: User["role"]) {
  people[key] = (await payload.create({ collection: "people", data: { name: `${key} Person`, slug: `assign-${key}`, status: "active" } })).id;
  const user = await payload.create({ collection: "users", data: { email: `assign-${key}@example.test`, password: `pw-${key}-123456`, name: `${key[0]!.toUpperCase()}${key.slice(1)}`, role, enabled: true, linkedPerson: people[key] } });
  accounts[key] = { ...user, collection: "users" } as User;
}
const reqAs = (key: string) => createLocalReq({ user: accounts[key] }, payload);
const as = async (key: string) => ({ req: await reqAs(key), overrideAccess: false as const });

async function call<T = Record<string, unknown>>(method: string, path: string, key: string, data?: unknown): Promise<{ status: number; body: T }> {
  const endpoint = newsroomEndpoints.find((candidate) => candidate.method === method && candidate.path === path)!;
  const req = await reqAs(key);
  Object.assign(req, { routeParams: {}, data, searchParams: new URLSearchParams() });
  const response = (await endpoint.handler(req)) as Response;
  return { status: response.status, body: (await response.json()) as T };
}
const list = async (key: string) => (await call<AssignmentsPayload>("get", "/byline/assignments", key)).body;
const act = (key: string, data: Record<string, unknown>) => call<{ results: Array<{ id: string; ok: boolean; error?: string }> }>("post", "/byline/assignments/actions", key, data);
const newTask = (key: string, data: Record<string, unknown>) => call<{ tasks: Array<{ id: number }> }>("post", "/byline/tasks", key, data);
const task = async (id: number) => (await payload.findByID({ collection: "tasks", id, depth: 0, overrideAccess: true }));
const ids = (value: unknown) => (Array.isArray(value) ? value.map((entry) => (typeof entry === "object" && entry ? (entry as { id: number }).id : entry)) : []);

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `${url.pathname}_assignments`;
  process.env.DATABASE_URL = url.toString();
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  await account("editor", "editor");
  await account("alice", "staff");
  await account("bob", "staff");
  await account("carol", "staff");
  section = (await payload.create({ collection: "sections", data: { name: "Sports", slug: "sports" } })).id;
  story = (await payload.create({ collection: "stories", draft: true, data: { headline: "Band wins state", section, contributors: [people.alice] }, ...(await as("alice")) })).id;
  otherStory = (await payload.create({ collection: "stories", draft: true, data: { headline: "Pageant preview", section, contributors: [people.carol] }, ...(await as("carol")) })).id;
}, 300_000);

afterAll(async () => {
  await payload?.db?.destroy?.();
});

describe("newsroom tasks", () => {
  let personal = 0;

  it("lets anyone keep a newsroom task for themselves, recording who made it", async () => {
    const created = await newTask("alice", { title: "Return the camera bag", priority: "normal" });
    expect(created.status).toBe(200);
    personal = created.body.tasks[0]!.id;
    const row = await task(personal);
    expect(row.story ?? null).toBeNull();
    expect(row.collection ?? null).toBeNull();
    expect(ids(row.assignees)).toEqual([accounts.alice.id]);
    expect(Number(row.createdBy)).toBe(accounts.alice.id);
  });

  it("keeps staff from assigning newsroom work to someone else", async () => {
    const refused = await newTask("alice", { title: "Bob: update the staff list", assigneeId: accounts.bob.id, priority: "normal" });
    expect(refused.status).toBe(403);
  });

  it("hides a newsroom task from anyone who neither made it nor holds it, and shows it to editors", async () => {
    expect((await payload.find({ collection: "tasks", where: { id: { equals: personal } }, ...(await as("bob")) })).docs).toHaveLength(0);
    expect((await payload.find({ collection: "tasks", where: { id: { equals: personal } }, ...(await as("editor")) })).docs).toHaveLength(1);
  });

  it("lets an editor reassign it, tells the new assignee, and keeps it visible to its creator", async () => {
    const reassigned = await act("editor", { action: "assign", ids: [`task-${personal}`], assigneeId: accounts.bob.id });
    expect(reassigned.body.results).toEqual([{ id: `task-${personal}`, ok: true }]);
    expect((await payload.find({ collection: "tasks", where: { id: { equals: personal } }, ...(await as("alice")) })).docs).toHaveLength(1);
    expect((await payload.find({ collection: "tasks", where: { id: { equals: personal } }, ...(await as("bob")) })).docs).toHaveLength(1);
    const notices = await payload.find({ collection: "notifications", where: { and: [{ recipient: { equals: accounts.bob.id } }, { kind: { equals: "taskAssignments" } }] }, overrideAccess: true });
    expect(notices.docs).toHaveLength(1);
    const bobInbox = await inbox(screenContext(await reqAs("bob"), "America/New_York"));
    expect(bobInbox.items[0]).toMatchObject({ kind: "taskAssignments", href: `/admin/assignments?item=task-${personal}` });
  });

  it("never lets a story task leave its story", async () => {
    const onStory = await payload.create({ collection: "tasks", data: { story, title: "Get the final score", assignees: [accounts.alice.id] }, ...(await as("alice")) });
    // The field cannot be updated at all, so the attempt leaves the story in place.
    await payload.update({ collection: "tasks", id: onStory.id, data: { story: null, collection: null }, ...(await as("editor")) }).catch(() => undefined);
    expect(Number((await task(onStory.id)).story)).toBe(story);
  });
});

describe("acknowledgment and blocked state", () => {
  let shared = 0;

  beforeAll(async () => {
    shared = (await payload.create({ collection: "tasks", data: { title: "Shoot the pep rally", assignees: [accounts.bob.id, accounts.carol.id] }, ...(await as("editor")) })).id;
  });

  it("lets each assignee acknowledge only for themselves", async () => {
    const result = await act("bob", { action: "acknowledge", ids: [`task-${shared}`] });
    expect(result.body.results[0]).toMatchObject({ ok: true });
    expect(ids((await task(shared)).acknowledgedBy)).toEqual([accounts.bob.id]);

    // Not an assignee: refused, per item.
    const outsider = await act("alice", { action: "acknowledge", ids: [`task-${shared}`] });
    expect(outsider.body.results[0]!.ok).toBe(false);

    // Writing someone else's acknowledgment directly is refused by the collection itself.
    await expect(payload.update({ collection: "tasks", id: shared, data: { acknowledgedBy: [accounts.bob.id, accounts.carol.id] }, ...(await as("bob")) })).rejects.toThrow(/only your own/);
  });

  it("keeps two acknowledgments made at once", async () => {
    await act("bob", { action: "unacknowledge", ids: [`task-${shared}`] });
    await Promise.all([act("bob", { action: "acknowledge", ids: [`task-${shared}`] }), act("carol", { action: "acknowledge", ids: [`task-${shared}`] })]);
    expect(ids((await task(shared)).acknowledgedBy).sort()).toEqual([accounts.bob.id, accounts.carol.id].sort());
  });

  it("drops an acknowledgment when its person is no longer assigned", async () => {
    await payload.update({ collection: "tasks", id: shared, data: { assignees: [accounts.carol.id] }, ...(await as("editor")) });
    expect(ids((await task(shared)).acknowledgedBy)).toEqual([accounts.carol.id]);
  });

  it("records what work is waiting on, and needs a reason", async () => {
    const empty = await act("carol", { action: "block", ids: [`task-${shared}`], reason: "  " });
    expect(empty.body.results[0]).toMatchObject({ ok: false, error: "Say what it is waiting on." });
    await act("carol", { action: "block", ids: [`task-${shared}`], reason: "  Waiting on the principal's OK  " });
    expect((await task(shared)).blockedReason).toBe("Waiting on the principal's OK");
    const row = (await list("carol")).assignments.find((entry) => entry.id === `task-${shared}`)!;
    expect(row).toMatchObject({ state: "blocked", blockedReason: "Waiting on the principal's OK" });
    await act("carol", { action: "unblock", ids: [`task-${shared}`] });
    expect((await task(shared)).blockedReason ?? null).toBeNull();
  });
});

describe("the read model", () => {
  let media = 0;

  beforeAll(async () => {
    media = (await payload.create({ collection: "production-assignments", data: { story, title: "Trophy photo", type: "photo", status: "needed", assignees: [] }, ...(await as("editor")) })).id;
    await payload.create({ collection: "tasks", data: { story: otherStory, title: "Interview the director", assignees: [accounts.carol.id] }, ...(await as("carol")) });
  });

  it("shows staff their own stories' work and what is assigned to them, nothing else", async () => {
    const alice = await list("alice");
    const titles = alice.assignments.map((row) => row.title);
    expect(titles).toContain("Band wins state");
    expect(titles).toContain("Trophy photo");
    expect(titles).not.toContain("Interview the director");
    expect(titles).not.toContain("Pageant preview");
    expect(alice.viewer.editor).toBe(false);
  });

  it("gives editors the newsroom, with story rows owned by writers and editor", async () => {
    const desk = await list("editor");
    const storyRow = desk.assignments.find((row) => row.id === `story-${story}`) as Assignment;
    expect(storyRow).toMatchObject({ kind: "story", section: { id: section, name: "Sports" } });
    expect(storyRow.assignees.map((person) => person.id)).toContain(accounts.alice.id);
    expect(desk.assignments.find((row) => row.id === `production-${media}`)).toMatchObject({ kind: "media", assignees: [], state: "todo" });
    expect(desk.errors).toEqual([]);
  });

  it("hands media in when its assignee finishes, and closes it when an editor does", async () => {
    await act("editor", { action: "assign", ids: [`production-${media}`], assigneeId: accounts.bob.id });
    const handedIn = await act("bob", { action: "complete", ids: [`production-${media}`] });
    expect(handedIn.body.results[0]!.ok).toBe(true);
    expect((await payload.findByID({ collection: "production-assignments", id: media, overrideAccess: true })).status).toBe("uploaded");
    expect((await list("editor")).assignments.find((row) => row.id === `production-${media}`)?.state).toBe("awaiting-review");
    await act("editor", { action: "complete", ids: [`production-${media}`] });
    expect((await payload.findByID({ collection: "production-assignments", id: media, overrideAccess: true })).status).toBe("done");
  });

  it("applies a bulk action item by item and reports each failure", async () => {
    const first = (await payload.create({ collection: "tasks", data: { title: "Order pizza for layout night" }, ...(await as("editor")) })).id;
    const second = (await payload.create({ collection: "tasks", data: { title: "Print the budget" }, ...(await as("editor")) })).id;
    const result = await act("editor", { action: "complete", ids: [`task-${first}`, `story-${story}`, `task-${second}`, "nonsense"] });
    expect(result.body.results.map((entry) => [entry.id, entry.ok])).toEqual([[`task-${first}`, true], [`story-${story}`, false], [`task-${second}`, true], ["nonsense", false]]);
    expect((await task(first)).state).toBe("completed");
    expect((await task(second)).state).toBe("completed");
    const completed = (await list("editor")).assignments.filter((row) => row.state === "done").map((row) => row.recordId);
    expect(completed).toEqual(expect.arrayContaining([first, second]));
  });

  it("lists recently completed tasks that were created already done", async () => {
    const imported = (await payload.create({ collection: "tasks", data: { title: "Archive last year's issues", state: "completed", assignees: [accounts.bob.id] }, overrideAccess: true, context: { bylineSystem: true } })).id;
    expect((await task(imported)).completedAt ?? null).toBeNull();
    expect((await list("bob")).assignments.find((row) => row.id === `task-${imported}`)?.state).toBe("done");
  });

  it("refuses an unknown action and an empty selection", async () => {
    expect((await act("editor", { action: "delete", ids: ["task-1"] })).status).toBe(400);
    expect((await act("editor", { action: "complete", ids: [] })).status).toBe(400);
  });
});

describe("Home", () => {
  it("gives editors the newsroom block and staff none", async () => {
    const editorHome = (await call<HomeBootstrap>("get", "/byline/home", "editor")).body;
    expect(editorHome.newsroom?.lists.unassigned.href).toBe("/admin/assignments?view=unassigned");
    expect(editorHome.capabilities.newsroomTasks).toBe(true);
    const staffHome = (await call<HomeBootstrap>("get", "/byline/home", "alice")).body;
    expect(staffHome.newsroom ?? null).toBeNull();
  });
});
