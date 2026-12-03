import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorization, consentTicket, MCP_READ_WRITE, mcpConfig } from "../../src/mcp/config";
import { authorizationMetadata, beginAuthorization, disconnect, exchangeToken, finishAuthorization, handleMcp, resourceMetadata } from "../../src/mcp/http";
import { connectedApps } from "../../src/mcp/oauth";
import { mcpDb, mcpGrants } from "../../src/mcp/db";
import type { Story, User } from "../../src/payload-types";
import { relationId } from "../../src/access/user";
import { plainTextToLexical } from "../../src/newsroom/live-text";

const settings = mcpConfig({ BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_MCP_CLIENTS: JSON.stringify([
  { id: "test-client", name: "Test client", allowWrite: true, redirectUris: ["https://client.example.test/callback"] },
  { id: "secret-client", name: "Confidential client", redirectUris: ["https://client.example.test/callback"], secret: "s".repeat(40) }
]) })!;
let payload: Payload, storyId: number;
const users: Record<string, User> = {}, cookies: Record<string, string> = {};
const password = "Byline-test-password-1234";

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!); url.pathname += "_mcp"; process.env.DATABASE_URL = url.toString();
  process.env.BYLINE_NEWSROOM_URL = settings.origin;
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  for (const [key, role] of [["admin", "administrator"], ["writer", "staff"], ["other", "staff"], ["participant", "staff"] ] as const) {
    const person = await payload.create({ collection: "people", data: { name: key, slug: `mcp-${key}`, status: "active" } });
    const user = await payload.create({ collection: "users", data: { email: `mcp-${key}@example.test`, name: key, role, enabled: true, linkedPerson: person.id, password } });
    users[key] = { ...user, collection: "users" } as User;
    const login = await payload.login({ collection: "users", data: { email: user.email, password } });
    cookies[key] = `${payload.config.cookiePrefix}-token=${login.token}`;
  }
  const story = await payload.create({ collection: "stories", draft: true, data: { headline: "MCP private planning story", contributors: [users.writer.linkedPerson as number] }, user: users.writer, overrideAccess: false });
  storyId = story.id;
  await payload.create({ collection: "tasks", data: { title: "Private writer assignment", story: storyId, assignees: [users.writer.id], state: "open", priority: "normal" }, user: users.admin, overrideAccess: false });
  await payload.create({ collection: "tasks", data: { title: "Participant assignment", story: storyId, assignees: [users.participant.id], state: "open", priority: "normal" }, user: users.admin, overrideAccess: false });
  await payload.create({ collection: "sources", data: { story: storyId, label: "CONFIDENTIAL_SOURCE_SENTINEL", notes: "PRIVATE_NOTE_SENTINEL", status: "planned", assignees: [users.writer.id] }, user: users.writer, overrideAccess: false });
});
afterAll(async () => { await payload?.db.destroy?.(); });

function oauthParams(clientId = "test-client", scope = "byline:read") {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: "https://client.example.test/callback", response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "client-state", resource: settings.resource, scope });
  return { verifier, query };
}
const form = (path: string, params: URLSearchParams, cookie?: string, origin = settings.origin) => new Request(settings.origin + path, { method: "POST", body: params, headers: { origin, ...(cookie ? { cookie } : {}) } });
function approveParams(key: string, query: URLSearchParams) {
  const auth = authorization(query, settings)!;
  return new URLSearchParams({ ...auth, ticket: consentTicket(auth, users[key].id, payload.secret), decision: "approve" });
}
async function codeFor(key: string, clientId = "test-client", scope = "byline:read") {
  const { verifier, query } = oauthParams(clientId, scope);
  const response = await finishAuthorization(payload, form("/mcp/authorize", approveParams(key, query), cookies[key]), settings);
  expect(response.status).toBe(303);
  const location = new URL(response.headers.get("location")!);
  expect(location.searchParams.get("state")).toBe("client-state");
  const code = location.searchParams.get("code");
  expect(code).toBeTruthy();
  return { verifier, code: code!, clientId };
}
function tokenParams({ verifier, code, clientId }: Awaited<ReturnType<typeof codeFor>>) {
  return new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, redirect_uri: "https://client.example.test/callback", code_verifier: verifier, code, resource: settings.resource });
}
async function issue(key: string, clientId = "test-client", scope = "byline:read") {
  const code = await codeFor(key, clientId, scope);
  const params = tokenParams(code);
  if (clientId === "secret-client") params.set("client_secret", "s".repeat(40));
  const response = await exchangeToken(payload, form("/mcp/token", params), settings);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body).toMatchObject({ token_type: "Bearer", scope });
  return body as { access_token: string; refresh_token: string; expires_in: number };
}
const rpc = (token?: string, extra: HeadersInit = {}) => new Request(settings.resource, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1" } } }) });
async function clientFor(access: string, modern = true) {
  const transport = new StreamableHTTPClientTransport(new URL(settings.resource), {
    requestInit: { headers: { Authorization: `Bearer ${access}` } },
    fetch: (url, init) => handleMcp(payload, new Request(url, init), settings)
  });
  const client = new Client({ name: "test", version: "1" }, modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {});
  await client.connect(transport);
  return client;
}

describe("OAuth-backed MCP", () => {
  it("advertises the canonical resource and requires a dedicated bearer credential", async () => {
    expect(await resourceMetadata(settings).json()).toMatchObject({ resource: settings.resource, authorization_servers: [settings.origin] });
    expect(await authorizationMetadata(settings).json()).toMatchObject({ code_challenge_methods_supported: ["S256"] });
    const challenge = await handleMcp(payload, rpc(undefined, { cookie: cookies.admin }), settings);
    expect(challenge.status).toBe(401);
    expect(challenge.headers.get("www-authenticate")).toContain("oauth-protected-resource/mcp");
    expect((await handleMcp(payload, rpc(undefined, { origin: "https://evil.example.test" }), settings)).status).toBe(403);
    const { query } = oauthParams();
    expect(beginAuthorization(new Request(`${settings.origin}/mcp/authorize?${query}`), settings, "/admin").headers.get("location")).toContain("/admin/connected-apps?");
  });

  it("requires authorized browser consent, exact redirect and one-time PKCE code", async () => {
    const { query } = oauthParams();
    const approval = approveParams("writer", query);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval, cookies.other), settings)).status).toBe(400);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval, cookies.writer, "https://evil.example.test"), settings)).status).toBe(403);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval), settings)).status).toBe(403);
    const code = await codeFor("writer");
    const invalid = tokenParams(code); invalid.set("code_verifier", "z".repeat(43));
    expect((await exchangeToken(payload, form("/mcp/token", invalid), settings)).status).toBe(400);
    const good = await codeFor("writer");
    const responses = await Promise.all([1, 2].map(() => exchangeToken(payload, form("/mcp/token", tokenParams(good)), settings)));
    expect(responses.map((row) => row.status).sort()).toEqual([200, 400]);
  });

  it("requires confidential client credentials and cannot use an authorization code for another client", async () => {
    const code = await codeFor("writer", "secret-client");
    expect((await exchangeToken(payload, form("/mcp/token", tokenParams(code)), settings)).status).toBe(400);
    const params = tokenParams(code); params.set("client_secret", "s".repeat(40));
    expect((await exchangeToken(payload, form("/mcp/token", params), settings)).status).toBe(200);
  });

  it("uses the actual MCP SDK and preserves manager / participant / unrelated-user boundaries", async () => {
    for (const [key, modern] of [["writer", true], ["participant", false], ["other", true]] as const) {
      const token = await issue(key);
      const client = await clientFor(token.access_token, modern);
      try {
        const catalog = await client.listTools();
        expect(catalog.tools.map((row) => row.name).sort()).toEqual(["appointment_get", "byline_identity", "newsroom_schedule", "newsroom_today", "production_get", "sections_list", "staff_list", "stories_list", "stories_search", "story_get", "task_get"]);
        expect(catalog.tools.every((row) => row.annotations?.readOnlyHint === true)).toBe(true);
        if (key === "writer") {
          const denied = await client.callTool({ name: "story_create", arguments: { requestId: randomUUID(), title: "Forbidden read-only pitch" } }).catch(() => ({ isError: true }));
          expect(denied.isError).toBe(true);
          expect((await payload.find({ collection: "stories", where: { headline: { equals: "Forbidden read-only pitch" } }, draft: true })).totalDocs).toBe(0);
        }
        const story = await client.callTool({ name: "story_get", arguments: { id: storyId } });
        const serialized = JSON.stringify(story);
        expect(serialized).not.toMatch(/CONFIDENTIAL_SOURCE_SENTINEL|PRIVATE_NOTE_SENTINEL/);
        if (key === "other") expect(story.isError).toBe(true);
        else {
          expect(story.isError).not.toBe(true);
          expect(serialized).toContain("Participant assignment");
          if (key === "participant") expect(serialized).not.toContain("Private writer assignment");
          else expect(serialized).toContain("Private writer assignment");
        }
        const home = await client.callTool({ name: "newsroom_today", arguments: {} });
        expect(home.isError).not.toBe(true);
        expect(JSON.stringify(home).includes("MCP private planning story")).toBe(key !== "other");
      } finally { await client.close(); }
    }
  });

  it("rotates refresh credentials atomically, stores digests only, and revokes by the owning account", async () => {
    const token = await issue("writer");
    const grant = (await mcpDb(payload).select().from(mcpGrants)).find((row) => row.accessHash === createHash("sha256").update(token.access_token).digest("hex"))!;
    expect(grant.refreshHash).toBe(createHash("sha256").update(token.refresh_token).digest("hex"));
    const refresh = new URLSearchParams({ grant_type: "refresh_token", client_id: "test-client", refresh_token: token.refresh_token });
    const responses = await Promise.all([1, 2].map(() => exchangeToken(payload, form("/mcp/token", refresh), settings)));
    expect(responses.map((row) => row.status).sort()).toEqual([200, 400]);
    const replacement = await responses.find((row) => row.ok)!.json();
    expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(401);
    expect((await handleMcp(payload, rpc(replacement.access_token), settings)).status).toBe(200);
    const revoke = new URLSearchParams({ id: grant.id });
    await disconnect(payload, form("/mcp/disconnect", revoke, cookies.other), settings, "/admin");
    expect((await handleMcp(payload, rpc(replacement.access_token), settings)).status).toBe(200);
    await disconnect(payload, form("/mcp/disconnect", revoke, cookies.writer), settings, "/admin");
    expect((await handleMcp(payload, rpc(replacement.access_token), settings)).status).toBe(401);
    expect((await connectedApps(payload, users.writer.id)).some((row) => row.id === grant.id)).toBe(false);
  });

  it("never promotes a read grant through refresh, and write consent is limited to opted-in clients", async () => {
    const token = await issue("writer");
    const params = new URLSearchParams({ grant_type: "refresh_token", client_id: "test-client", refresh_token: token.refresh_token, scope: MCP_READ_WRITE });
    expect((await exchangeToken(payload, form("/mcp/token", params), settings)).status).toBe(400);
    expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(200);
    expect(authorization(oauthParams("secret-client", MCP_READ_WRITE).query, settings)).toBeNull();
    const elevated = await issue("writer", "test-client", MCP_READ_WRITE);
    const restricted = { ...settings, clients: settings.clients.map((row) => ({ ...row, allowWrite: false })) };
    expect((await handleMcp(payload, rpc(elevated.access_token), restricted)).status).toBe(401);
    const downgrade = new URLSearchParams({ grant_type: "refresh_token", client_id: "test-client", refresh_token: elevated.refresh_token, scope: "byline:read" });
    const response = await exchangeToken(payload, form("/mcp/token", downgrade), settings);
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scope).toBe("byline:read");
    const client = await clientFor(body.access_token);
    try {
      const catalog = await client.listTools();
      expect(catalog.tools.every((row) => row.annotations?.readOnlyHint === true)).toBe(true);
    } finally { await client.close(); }
  });

  it("creates and safely edits drafts and workflows, preserving permissions and replay receipts", async () => {
    const grant = await issue("admin", "test-client", MCP_READ_WRITE);
    const client = await clientFor(grant.access_token);
    const other = await clientFor((await issue("other", "test-client", MCP_READ_WRITE)).access_token);
    const section = await payload.create({ collection: "sections", data: { name: "MCP news", slug: "mcp-news" } });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (name: string, args: Record<string, unknown>) => {
      const response = await call(name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    try {
      const names = (await client.listTools()).tools.map((row) => row.name);
      expect(names).toContain("story_draft_update");
      expect(names).not.toContain("story_publish");
      const input = { requestId: randomUUID(), title: "Agent-created pitch", sectionId: section.id, writerIds: [users.writer.id], deadline: "2026-12-09" };
      const first = await ok("story_create", input);
      const replay = await ok("story_create", input);
      expect(replay).toMatchObject({ storyId: first.storyId, replayed: true });
      expect((await call("story_create", { ...input, title: "Different" })).isError).toBe(true);
      expect((await payload.find({ collection: "stories", where: { headline: { equals: input.title } }, draft: true })).totalDocs).toBe(1);
      const id = first.storyId;
      const draft = await ok("story_draft_get", { id });
      const change = { requestId: randomUUID(), id, expectedRevision: draft.revision, patch: { headline: "Agent-edited headline", body: { mode: "replace", text: "First paragraph.\n\nSecond paragraph." } } };
      const saved = await ok("story_draft_update", change);
      expect(saved.savedAs).toBe("draft");
      expect((await ok("story_draft_update", change)).replayed).toBe(true);
      expect((await call("story_draft_update", { ...change, requestId: randomUUID() })).isError).toBe(true);
      expect(await ok("story_draft_get", { id })).toMatchObject({ headline: "Agent-edited headline", bodyText: "First paragraph.\n\nSecond paragraph." });
      expect((await payload.findByID({ collection: "stories", id, draft: true }))._status).toBe("draft");
      const denied = await other.callTool({ name: "story_draft_get", arguments: { id } });
      expect(denied.isError).toBe(true);
      const plan = await ok("story_plan_get", { id });
      const planned = await ok("story_plan_update", { requestId: randomUUID(), id, expectedRevision: plan.revision, patch: { brief: "Plan the interviews.", deadline: "2026-12-11", editorId: users.admin.id } });
      expect((await call("story_plan_update", { requestId: randomUUID(), id, expectedRevision: plan.revision, patch: { deadline: "2026-12-15" } })).isError).toBe(true);
      const lifecycle = await ok("story_move", { requestId: randomUUID(), id, expectedRevision: planned.planRevision, transition: "accept-pitch" });
      expect(lifecycle.phase).toBe("reporting");
      expect((await ok("story_move", { requestId: randomUUID(), id, expectedRevision: lifecycle.planRevision, transition: "start-drafting" })).phase).toBe("drafting");
      const latest = await ok("story_draft_get", { id });
      const submitted = await ok("story_submit_for_review", { requestId: randomUUID(), id, expectedRevision: latest.revision });
      expect(submitted.storyId).toBe(id);
      expect((await payload.findByID({ collection: "stories", id, draft: true }))._status).toBe("draft");
    } finally { await client.close(); await other.close(); }
  });

  it("writes task, appointment and production work with fresh revisions and scoped roles", async () => {
    const writer = await clientFor((await issue("writer", "test-client", MCP_READ_WRITE)).access_token);
    const participant = await clientFor((await issue("participant", "test-client", MCP_READ_WRITE)).access_token);
    const other = await clientFor((await issue("other", "test-client", MCP_READ_WRITE)).access_token);
    const invoke = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await invoke(client, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    try {
      const input = { requestId: randomUUID(), storyId, title: "Agent task", assigneeIds: [users.participant.id], dueAt: "2026-12-08T16:00:00-05:00" };
      const parallel = await Promise.all([ok(writer, "task_create", input), ok(writer, "task_create", input)]);
      expect(parallel.map((row) => row.taskId)).toEqual([parallel[0].taskId, parallel[0].taskId]);
      expect(parallel.map((row) => row.replayed).sort()).toEqual([false, true]);
      const taskId = parallel[0].taskId;
      expect((await invoke(other, "task_get", { id: taskId })).isError).toBe(true);
      const task = await ok(participant, "task_get", { id: taskId });
      expect(task.dueAt).toBe("2026-12-08T21:00:00.000Z");
      expect((await invoke(participant, "task_update", { requestId: randomUUID(), id: taskId, expectedUpdatedAt: task.updatedAt, patch: { assigneeIds: [users.other.id] } })).isError).toBe(true);
      await ok(participant, "task_update", { requestId: randomUUID(), id: taskId, expectedUpdatedAt: task.updatedAt, patch: { state: "completed" } });
      expect((await ok(writer, "task_get", { id: taskId })).state).toBe("completed");
      expect((await invoke(writer, "task_update", { requestId: randomUUID(), id: taskId, expectedUpdatedAt: task.updatedAt, patch: { state: "open" } })).isError).toBe(true);
      const appointment = await ok(participant, "appointment_create", { requestId: randomUUID(), storyId, title: "Interview window", kind: "interview", assigneeIds: [users.participant.id], timing: { scheduleMode: "window", windowStart: "2026-12-10", windowEnd: "2026-12-12" } });
      const dateWindow = await ok(writer, "appointment_get", { id: appointment.appointmentId });
      expect(dateWindow).toMatchObject({ scheduleMode: "window", startAt: null, windowStart: "2026-12-10" });
      await ok(writer, "appointment_update", { requestId: randomUUID(), id: appointment.appointmentId, expectedUpdatedAt: dateWindow.updatedAt, patch: { timing: { scheduleMode: "exact", startAt: "2026-12-10T15:30:00-05:00" } } });
      expect(await ok(writer, "appointment_get", { id: appointment.appointmentId })).toMatchObject({ scheduleMode: "exact", startAt: "2026-12-10T20:30:00.000Z", windowStart: null });
      const production = await ok(writer, "production_create", { requestId: randomUUID(), storyId, title: "Photo assignment", type: "photo", assigneeIds: [users.participant.id] });
      const assignment = await ok(participant, "production_get", { id: production.assignmentId });
      expect((await invoke(participant, "production_update", { requestId: randomUUID(), id: production.assignmentId, expectedUpdatedAt: assignment.updatedAt, patch: { title: "Not permitted" } })).isError).toBe(true);
      await ok(participant, "production_update", { requestId: randomUUID(), id: production.assignmentId, expectedUpdatedAt: assignment.updatedAt, patch: { status: "in-progress" } });
      const schedule = await ok(writer, "newsroom_schedule", { from: "2026-12-09", to: "2026-12-11" });
      expect(JSON.stringify(schedule)).toContain("Interview window");
      expect(JSON.stringify(schedule)).not.toMatch(/CONFIDENTIAL_SOURCE_SENTINEL|PRIVATE_NOTE_SENTINEL/);
    } finally { await writer.close(); await participant.close(); await other.close(); }
  });

  it("isolates every legacy batch call in its own Payload transaction", async () => {
    const grant = await issue("writer", "test-client", MCP_READ_WRITE);
    const entries = [
      { storyId, title: "Legacy batch task A" },
      { storyId: 2147483647, title: "Legacy batch forbidden task" },
      { storyId, title: "Legacy batch task B" }
    ];
    const response = await handleMcp(payload, new Request(settings.resource, {
      method: "POST",
      headers: { authorization: `Bearer ${grant.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-03-26" },
      body: JSON.stringify(entries.map((args, index) => ({ jsonrpc: "2.0", id: index + 1, method: "tools/call", params: { name: "task_create", arguments: { ...args, requestId: randomUUID() } } })))
    }), settings);
    expect(response.status).toBe(200);
    const raw = await response.text();
    const results = response.headers.get("content-type")?.includes("text/event-stream")
      ? raw.split("\n").filter((line) => line.startsWith("data:")).flatMap((line) => JSON.parse(line.slice(5).trim()))
      : JSON.parse(raw);
    expect(results, raw).toHaveLength(3);
    expect(results.find((row: any) => row.id === 1).result.isError).not.toBe(true);
    expect(results.find((row: any) => row.id === 2).result.isError).toBe(true);
    expect(results.find((row: any) => row.id === 3).result.isError).not.toBe(true);
    const tasks = await payload.find({ collection: "tasks", where: { title: { in: entries.map((row) => row.title) } }, pagination: false });
    expect(tasks.docs.map((row) => row.title).sort()).toEqual(["Legacy batch task A", "Legacy batch task B"]);
  });

  it("never mutates the published version, refuses lossy rich-text replacement and respects even the same account's editor lock", async () => {
    const token = await issue("admin", "test-client", MCP_READ_WRITE);
    const client = await clientFor(token.access_token);
    const section = await payload.create({ collection: "sections", data: { name: "Published MCP test", slug: "mcp-published" } });
    const body = plainTextToLexical("Original published prose.") as unknown as NonNullable<Story["body"]>;
    const paragraph = body.root.children[0] as any;
    paragraph.children[0].format = 1; // native bold text; replacement must not discard it
    const publicStory = await payload.create({ collection: "stories", data: { headline: "Published original", section: section.id, body, contributors: [Number(relationId(users.writer.linkedPerson))], _status: "published" } as never, user: users.admin, overrideAccess: false });
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const current = async () => {
      const response = await call("story_draft_get", { id: publicStory.id });
      expect(response.isError).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    try {
      const draft = await current();
      expect(draft.canReplaceBody).toBe(false);
      const replace = await call("story_draft_update", { requestId: randomUUID(), id: publicStory.id, expectedRevision: draft.revision, patch: { body: { mode: "replace", text: "Discard formatting" } } });
      expect(replace.isError).toBe(true);
      const edit = { requestId: randomUUID(), id: publicStory.id, expectedRevision: draft.revision, patch: { headline: "New private rewrite", body: { mode: "append", text: "Added prose only in draft." } } };
      const lock = await payload.create({ collection: "payload-locked-documents", data: { document: { relationTo: "stories", value: publicStory.id }, globalSlug: null, user: { relationTo: "users", value: users.admin.id } }, overrideAccess: true });
      expect((await call("story_draft_update", edit)).isError).toBe(true);
      await payload.delete({ collection: "payload-locked-documents", id: lock.id, overrideAccess: true });
      const saved = await call("story_draft_update", edit);
      expect(saved.isError, JSON.stringify(saved)).not.toBe(true);
      const published = await payload.findByID({ collection: "stories", id: publicStory.id, draft: false, depth: 0 });
      const latest = await payload.findByID({ collection: "stories", id: publicStory.id, draft: true, depth: 0 });
      expect(published.headline).toBe("Published original");
      expect(published._status).toBe("published");
      expect(JSON.stringify(published.body)).not.toContain("Added prose only in draft.");
      expect(latest.headline).toBe("New private rewrite");
      expect(latest.body?.root.children[0]).toEqual(published.body?.root.children[0]);
      expect(JSON.stringify(latest.body)).toContain("Added prose only in draft.");
      const grant = (await mcpDb(payload).select().from(mcpGrants)).find((row) => row.accessHash === createHash("sha256").update(token.access_token).digest("hex"))!;
      expect(grant.writeEnabled).toBe(true);
      await disconnect(payload, form("/mcp/disconnect", new URLSearchParams({ id: grant.id }), cookies.admin), settings, "/admin");
      expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(401);
    } finally { await client.close(); }
  });

  it("denies a disabled account even when its OAuth connection has not expired", async () => {
    const token = await issue("other");
    await payload.update({ collection: "users", id: users.other.id, data: { enabled: false } });
    expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(401);
  });
});
