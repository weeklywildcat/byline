import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { sql } from "@payloadcms/db-postgres";
import { createLocalReq, getPayload, initTransaction, killTransaction, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ActivityEntry, ActivityFilterOptions, ActivityPage, StaffProfile } from "@byline/newsroom-screens/activity/activity-model";
import { authorization, consentTicket, MCP_READ_WRITE, mcpConfig } from "../../src/mcp/config";
import { exchangeToken, finishAuthorization, handleMcp } from "../../src/mcp/http";
import { newsroomEndpoints } from "../../src/newsroom/endpoints";
import { storyVersions } from "../../src/newsroom/story-history";
import { screenContext } from "../../src/newsroom/screen-models";
import { actAsScheduledJob } from "../../src/activity/attribution";
import type { User } from "../../src/payload-types";

/**
 * Newsroom activity against real PostgreSQL (docs/newsroom-activity.md):
 * who did what and through which app, what each reader may see of it, and
 * that the feed pages and counts honestly.
 */

const settings = mcpConfig({ BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_MCP_CLIENTS: JSON.stringify([
  { id: "chatgpt-test", name: "ChatGPT", icon: "chatgpt", allowWrite: true, redirectUris: ["https://client.example.test/callback"] },
  { id: "ops-tool", name: "Ops tool", allowWrite: true, redirectUris: ["https://client.example.test/callback"] }
]) })!;

let payload: Payload;
const accounts: Record<string, User> = {};
const people: Record<string, number> = {};
const cookies: Record<string, string> = {};
const password = "Byline-activity-password-1234";
let story = 0;
let section = 0;

async function account(key: string, role: User["role"]) {
  people[key] = (await payload.create({ collection: "people", data: { name: `${key[0]!.toUpperCase()}${key.slice(1)} Person`, slug: `act-${key}`, status: "active" } })).id;
  const user = await payload.create({ collection: "users", data: { email: `act-${key}@example.test`, password, name: `${key[0]!.toUpperCase()}${key.slice(1)}`, role, enabled: true, linkedPerson: people[key] } });
  accounts[key] = { ...user, collection: "users" } as User;
  const login = await payload.login({ collection: "users", data: { email: user.email, password } });
  cookies[key] = `${payload.config.cookiePrefix}-token=${login.token}`;
}
const reqAs = (key: string) => createLocalReq({ user: accounts[key] }, payload);
const asUser = async (key: string) => ({ req: await reqAs(key), overrideAccess: false as const });

async function call<T>(method: string, path: string, key: string, options: { params?: Record<string, string>; query?: Record<string, string> } = {}): Promise<{ status: number; body: T }> {
  const endpoint = newsroomEndpoints.find((candidate) => candidate.method === method && candidate.path === path)!;
  expect(endpoint, `${method} ${path}`).toBeTruthy();
  const req = await reqAs(key);
  Object.assign(req, { routeParams: options.params ?? {}, searchParams: new URLSearchParams(options.query ?? {}) });
  const response = (await endpoint.handler(req)) as Response;
  return { status: response.status, body: (await response.json()) as T };
}
const feed = async (key: string, query: Record<string, string> = {}) => {
  const response = await call<ActivityPage>("get", "/byline/activity", key, { query: { limit: "50", ...query } });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return response.body;
};
const about = (items: ActivityEntry[], id: number, action?: string) => items.filter((item) => item.subject?.kind === "story" && item.subject.id === id && (!action || item.action === action));

/* -------------------------------------------------------- MCP connections */

async function token(key: string, clientId: string) {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: "https://client.example.test/callback", response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", resource: settings.resource, scope: MCP_READ_WRITE });
  const auth = authorization(query, settings)!;
  const approve = new URLSearchParams({ ...auth, ticket: consentTicket(auth, accounts[key]!.id, payload.secret), decision: "approve" });
  const approved = await finishAuthorization(payload, new Request(`${settings.origin}/mcp/authorize`, { method: "POST", body: approve, headers: { origin: settings.origin, cookie: cookies[key]! } }), settings);
  const code = new URL(approved.headers.get("location")!).searchParams.get("code")!;
  const exchange = new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, redirect_uri: "https://client.example.test/callback", code_verifier: verifier, code, resource: settings.resource });
  const response = await exchangeToken(payload, new Request(`${settings.origin}/mcp/token`, { method: "POST", body: exchange, headers: { origin: settings.origin } }), settings);
  return (await response.json()).access_token as string;
}

/** An MCP client that claims to be ChatGPT in every way a client can: its announced name and its headers. */
async function connect(access: string, claimedName = "ChatGPT") {
  const transport = new StreamableHTTPClientTransport(new URL(settings.resource), {
    requestInit: { headers: { Authorization: `Bearer ${access}`, "x-mcp-client": claimedName, "user-agent": `${claimedName}/1.0` } },
    fetch: (url, init) => handleMcp(payload, new Request(url, init), settings)
  });
  const client = new Client({ name: claimedName, version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(transport);
  const ok = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return response.structuredContent as Record<string, any>;
  };
  return { client, ok };
}

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname = `${url.pathname}_activity`;
  process.env.DATABASE_URL = url.toString();
  process.env.BYLINE_NEWSROOM_URL = settings.origin;
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  await account("admin", "administrator");
  await account("editor", "editor");
  await account("writer", "staff");
  await account("helper", "staff");
  await account("outsider", "staff");
  section = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  story = (await payload.create({ collection: "stories", draft: true, data: { headline: "Budget vote", section, contributors: [people.writer] }, ...(await asUser("writer")) })).id;
}, 300_000);

afterAll(async () => {
  await payload?.db?.destroy?.();
});

describe("direct attribution", () => {
  it("records a person's own change as theirs, in the log and on the version", async () => {
    const { items } = await feed("editor", { story: String(story) });
    expect(about(items, story, "story-created")).toEqual([expect.objectContaining({ actor: expect.objectContaining({ id: accounts.writer!.id, name: "Writer" }), attribution: { origin: "direct", application: null, onBehalfOf: null } })]);
    const versions = await storyVersions(screenContext(await reqAs("editor"), "America/Chicago"), story);
    expect(versions.versions[0]!.attribution).toMatchObject({ actor: { id: accounts.writer!.id }, origin: "direct", application: null });
  });
});

describe("MCP attribution", () => {
  let mcpStory = 0;

  it("attributes writes to the person through the grant's app, never what the client claims", async () => {
    // The Ops tool connection announces itself as ChatGPT everywhere it can.
    const ops = await connect(await token("writer", "ops-tool"), "ChatGPT");
    try {
      mcpStory = Number((await ops.ok("story_create", { requestId: randomUUID(), title: "Agent pitch", sectionId: section })).storyId);
    } finally { await ops.client.close(); }
    const { items } = await feed("editor", { story: String(mcpStory) });
    const created = about(items, mcpStory, "story-created")[0]!;
    expect(created.actor).toMatchObject({ id: accounts.writer!.id });
    expect(created.attribution).toEqual({ origin: "integration", application: { id: "ops-tool", name: "Ops tool", icon: "generic" }, onBehalfOf: null });
    const versions = await storyVersions(screenContext(await reqAs("editor"), "America/Chicago"), mcpStory);
    expect(versions.versions[0]!.attribution).toMatchObject({ actor: { id: accounts.writer!.id }, origin: "integration", application: { id: "ops-tool", name: "Ops tool" } });
    // No artificial account for the app, and no byline credit.
    expect((await payload.find({ collection: "users", where: { name: { in: ["ChatGPT", "Ops tool"] } }, overrideAccess: true })).totalDocs).toBe(0);
  });

  it("shows ChatGPT for the ChatGPT connection, and an MCP retry records nothing twice", async () => {
    const chatgpt = await connect(await token("writer", "chatgpt-test"));
    const input = { requestId: randomUUID(), storyId: story, title: "Call the clerk" };
    try {
      const first = await chatgpt.ok("task_create", input);
      const replay = await chatgpt.ok("task_create", input);
      expect(replay).toMatchObject({ taskId: first.taskId, replayed: true });
    } finally { await chatgpt.client.close(); }
    const { items } = await feed("editor", { story: String(story), category: "projects" });
    const tasks = about(items, story, "task-created");
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.attribution.application).toEqual({ id: "chatgpt-test", name: "ChatGPT", icon: "chatgpt" });
  });

  it("keeps the app's name after the connection is gone", async () => {
    await payload.db.drizzle.execute(sql`DELETE FROM "byline_mcp_grants"`);
    const { items } = await feed("editor", { story: String(mcpStory) });
    expect(about(items, mcpStory, "story-created")[0]!.attribution.application).toMatchObject({ name: "Ops tool" });
  });
});

describe("reliability", () => {
  it("leaves no activity for a write that rolls back", async () => {
    const before = (await payload.count({ collection: "story-activity", where: { action: { equals: "task-created" } }, overrideAccess: true })).totalDocs;
    const req = await reqAs("writer");
    await initTransaction(req);
    await payload.create({ collection: "tasks", data: { title: "Never happened", story, state: "open" }, req, overrideAccess: false });
    await killTransaction(req);
    expect((await payload.find({ collection: "tasks", where: { title: { equals: "Never happened" } }, overrideAccess: true })).totalDocs).toBe(0);
    expect((await payload.count({ collection: "story-activity", where: { action: { equals: "task-created" } }, overrideAccess: true })).totalDocs).toBe(before);
  });

  it("marks a scheduled publication as Byline's work, keeping who scheduled it apart", async () => {
    const scheduled = (await payload.create({ collection: "stories", draft: true, data: { headline: "Scheduled story", section, contributors: [people.writer] }, ...(await asUser("editor")) })).id;
    const req = await reqAs("editor");
    actAsScheduledJob(req, accounts.editor!.id);
    await payload.update({ collection: "stories", id: scheduled, data: { _status: "published", slug: "scheduled-story" }, req, overrideAccess: false });
    const { items } = await feed("editor", { story: String(scheduled) });
    expect(about(items, scheduled, "story-published")[0]).toMatchObject({ actor: null, attribution: { origin: "system", application: null, onBehalfOf: { id: accounts.editor!.id } } });
    // Byline's own saves are not anyone's edits.
    expect(about(items, scheduled, "story-edited").every((entry) => entry.attribution.origin !== "system")).toBe(true);
  });

  it("recognises Payload's scheduled-publish job running as the scheduler", async () => {
    const scheduled = (await payload.create({ collection: "stories", draft: true, data: { headline: "Job story", section, contributors: [people.writer] }, ...(await asUser("editor")) })).id;
    const job = await payload.create({ collection: "payload-jobs", data: { taskSlug: "schedulePublish", queue: "default", processing: true, input: { type: "publish", doc: { relationTo: "stories", value: String(scheduled) }, user: { relationTo: "users", value: accounts.editor!.id } } } as never, overrideAccess: true });
    try {
      // The job runs the update as the person who scheduled it.
      await payload.update({ collection: "stories", id: scheduled, data: { _status: "published", slug: "job-story" }, user: accounts.editor, overrideAccess: false });
    } finally {
      await payload.delete({ collection: "payload-jobs", id: job.id, overrideAccess: true });
    }
    const { items } = await feed("editor", { story: String(scheduled) });
    expect(about(items, scheduled, "story-published")[0]).toMatchObject({ actor: null, attribution: { origin: "system", onBehalfOf: { id: accounts.editor!.id } } });
  });

  it("pages deterministically: no entry twice, none skipped, newest first", async () => {
    for (let index = 0; index < 9; index += 1) await payload.create({ collection: "tasks", data: { title: `Follow-up ${index}`, story, state: "open" }, ...(await asUser("writer")) });
    const all = (await feed("editor", { story: String(story) })).items.map((item) => item.id);
    const paged: string[] = [];
    let cursor: string | null = null;
    do {
      const page: ActivityPage = await feed("editor", { story: String(story), limit: "4", ...(cursor ? { cursor } : {}) });
      expect(page.items.length).toBeLessThanOrEqual(4);
      paged.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(paged).toEqual(all);
    expect(new Set(paged).size).toBe(paged.length);
    const times = (await feed("editor", { story: String(story) })).items.map((item) => item.occurredAt);
    expect(times).toEqual([...times].sort().reverse());
    expect((await call("get", "/byline/activity", "editor", { query: { cursor: "forged" } })).status).toBe(400);
  });
});

describe("access", () => {
  it("shows a story's activity only to those who may open the story", async () => {
    expect(about((await feed("outsider")).items, story)).toEqual([]);
    expect(about((await feed("outsider", { story: String(story) })).items, story)).toEqual([]);
    expect(about((await feed("writer")).items, story).length).toBeGreaterThan(0);
  });

  it("shows someone on assigned work only their own actions on the story", async () => {
    const task = await payload.create({ collection: "tasks", data: { title: "Get photos", story, state: "open", assignees: [accounts.helper!.id] }, ...(await asUser("editor")) });
    await payload.update({ collection: "tasks", id: task.id, data: { state: "completed" }, ...(await asUser("helper")) });
    const mine = about((await feed("helper", { story: String(story) })).items, story);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((entry) => entry.actor?.id === accounts.helper!.id)).toBe(true);
  });

  it("hides confidential reporting material from anyone who can't read the material", async () => {
    const note = await payload.create({ collection: "reporting-notes", data: { story, text: "Tip from the clerk's office" } as never, ...(await asUser("writer")) });
    await payload.update({ collection: "reporting-notes", id: note.id, data: { confidential: true }, ...(await asUser("writer")) });
    const sees = async (key: string) => about((await feed(key, { story: String(story), category: "reporting" })).items, story, "material-made-confidential").length;
    expect(await sees("writer")).toBe(1);
    expect(await sees("admin")).toBe(1);
    // An editor who isn't this story's editor can read the story, but not its confidential material.
    expect(await sees("editor")).toBe(0);
    expect(JSON.stringify(await feed("editor"))).not.toContain("Tip from the clerk");
  });

  it("offers only readable choices as filters", async () => {
    const { body } = await call<ActivityFilterOptions>("get", "/byline/activity/filters", "outsider");
    expect(body.categories.map((category) => category.id)).toContain("media");
    expect(body.people.every((person) => person.active !== false)).toBe(true);
    expect(JSON.stringify(body)).not.toContain("Budget vote");
  });
});

describe("staff profiles", () => {
  it("counts each story once a day however many saves, and only work the reader can see", async () => {
    const story2 = (await payload.create({ collection: "stories", draft: true, data: { headline: "Second story", section, contributors: [people.writer] }, ...(await asUser("writer")) })).id;
    for (let index = 0; index < 5; index += 1) await payload.update({ collection: "stories", id: story2, draft: true, data: { headline: `Second story, take ${index}` }, ...(await asUser("writer")) });
    const editor = await call<StaffProfile>("get", "/byline/staff/:id", "editor", { params: { id: String(accounts.writer!.id) } });
    expect(editor.status).toBe(200);
    expect(editor.body.person).toMatchObject({ name: "Writer", self: false, role: "Staff" });
    const today = editor.body.contributions.days.at(-1)!;
    // Writing on two stories (Budget vote, Second story), however many versions; tasks and reporting count elsewhere or not at all.
    expect(today.categories.stories).toBe(3);
    expect(today.categories.reporting).toBeUndefined();
    const outsider = await call<StaffProfile>("get", "/byline/staff/:id", "outsider", { params: { id: String(accounts.writer!.id) } });
    expect(outsider.body.contributions.totals.stories ?? 0).toBe(0);
    expect(JSON.stringify(outsider.body)).not.toContain("Budget vote");
    expect((await call("get", "/byline/staff/:id", "outsider", { params: { id: "999999" } })).status).toBe(404);
  });
});

describe("offline historical contribution archive", () => {
  it("dry-runs, imports once, preserves dates and permissions, and rolls back only the named batch", async () => {
    const { importHistoricalActivity, rollbackHistoricalActivity } = await import("../../src/activity/historical-import");
    const { drizzleFor } = await import("../../src/publication-media/state");
    const archiveStory = (await payload.create({ collection: "stories", draft: true, data: { headline: "Archived budget report", section, contributors: [people.writer] }, ...(await asUser("writer")) })).id;
    await (await drizzleFor(payload)).execute(sql`UPDATE stories SET legacy_word_press_id = 55555 WHERE id = ${archiveStory}`);
    const manifest = { format: "byline-historical-activity/v1", batch: "historical-test", before: "2026-11-08T00:00:00Z", records: [
      { source: "ionos_wp", kind: "revision", sourceRecordId: 70, storyLegacyId: 55555, occurredAt: "2026-04-03T15:00:00Z", actor: { sourceUserId: 97, name: accounts.writer!.name } },
      { source: "bell_wp", kind: "activity", originalAction: "story_created", sourceRecordId: 70, storyLegacyId: 55555, occurredAt: "2026-04-02T15:00:00Z", actor: null }
    ] };
    const sameStory = async () => (await payload.find({ collection: "story-activity", where: { story: { equals: archiveStory } }, pagination: false, depth: 0 })).docs;
    const original = await sameStory();
    expect((await importHistoricalActivity(payload, manifest)).outcomes.map(row => row.status)).toEqual(["ready", "ready"]);
    expect(await sameStory()).toEqual(original);
    const bad = { ...manifest, records: [...manifest.records, { ...manifest.records[0], sourceRecordId: 71, storyLegacyId: 111111 }] };
    expect(await importHistoricalActivity(payload, bad, "apply")).toMatchObject({ blocked: true, inserted: 0 });
    expect(await sameStory()).toEqual(original);
    expect(await importHistoricalActivity(payload, manifest, "apply")).toMatchObject({ blocked: false, inserted: 2 });
    const imported = (await sameStory()).filter(row => row.historicalKey);
    expect(imported).toHaveLength(2);
    expect(imported.find(row => row.historicalSource === "ionos_wp")).toMatchObject({
      historicalKey: "ionos_wp:revision:70", historicalBatch: manifest.batch, historicalEvidence: "revision",
      actor: accounts.writer!.id, createdAt: "2026-04-03T15:00:00.000Z"
    });
    expect(imported.every(row => row.historicalImportedAt && row.updatedAt !== row.createdAt)).toBe(true);
    expect(await importHistoricalActivity(payload, manifest, "apply")).toMatchObject({ inserted: 0, outcomes: [expect.objectContaining({ status: "existing" }), expect.objectContaining({ status: "existing" })] });
    const history = await feed("writer", { story: String(archiveStory), from: "2026-04-01", to: "2026-04-04" });
    expect(history.items).toEqual([
      expect.objectContaining({ occurredAt: "2026-04-03T15:00:00.000Z", action: "legacy-story-revised", historical: { source: "ionos_wp", evidence: "revision" }, actor: expect.objectContaining({ id: accounts.writer!.id }) }),
      expect.objectContaining({ action: "story-created", historical: { source: "bell_wp", evidence: "unattributed" }, actor: null })
    ]);
    expect((await feed("outsider", { story: String(archiveStory), from: "2026-04-01", to: "2026-04-04" })).items).toEqual([]);
    const profile = await call<StaffProfile>("get", "/byline/staff/:id", "writer", { params: { id: String(accounts.writer!.id) }, query: { year: "2026" } });
    expect(profile.body.contributions.start).toBe("2026-01-01");
    const earlier = await call<StaffProfile>("get", "/byline/staff/:id", "writer", { params: { id: String(accounts.writer!.id) }, query: { year: "2025" } });
    expect(earlier.body.contributions).toMatchObject({ start: "2025-01-01", end: "2025-12-31", days: [] });
    expect(profile.body.contributions.days).toContainEqual({ day: "2026-04-03", count: 1, categories: { stories: 1 } });
    expect(profile.body.contributions.days.find(day => day.day === "2026-04-02")).toBeUndefined();
    expect(await rollbackHistoricalActivity(payload, manifest.batch)).toMatchObject({ count: 2, apply: false });
    expect(await rollbackHistoricalActivity(payload, manifest.batch, true)).toMatchObject({ count: 2, apply: true });
    expect(await sameStory()).toEqual(original);
  });
});
