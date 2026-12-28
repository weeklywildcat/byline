import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { authorization, CHATGPT_CLIENT_ID, consentTicket, MCP_READ_WRITE, MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_MANAGE_SCOPE, MCP_POLLS_SCOPE, MCP_POLL_RESULTS_SCOPE, mcpConfig } from "../../src/mcp/config";
import { authorizationMetadata, beginAuthorization, disconnect, exchangeToken, finishAuthorization, handleMcp, resourceMetadata } from "../../src/mcp/http";
import { resolveClient } from "../../src/mcp/cimd";
import { connectedApps, revokeConnection } from "../../src/mcp/oauth";
import { mcpDb, mcpGrants, mcpEventSubscriptions, mcpEventDeliveries } from "../../src/mcp/db";
import type { Story, User } from "../../src/payload-types";
import { relationId } from "../../src/access/user";
import { publicationLocalMinute } from "@byline/content";
import { pollDb } from "../../src/polls/server";
import { pollResponses } from "../../src/polls/db";
import { McpServer, createMcpHandler, type ServerCapabilities } from "@modelcontextprotocol/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { digest } from "../../src/mcp/config";
import { screenContext } from "../../src/newsroom/screen-models";
import { recordStoryActivity } from "../../src/newsroom/story-activity";
import { actThroughApplication } from "../../src/activity/attribution";
import { inTransaction } from "../../src/db/locks";
import { decryptSecret } from "../../src/analytics/crypto";
import type { WebhookSender } from "../../src/mcp/webhooks";
import { deliverDueEvents, registerEventHandlers } from "../../src/mcp/events";
import { plainTextToLexical } from "../../src/newsroom/live-text";
import * as fileInput from "../../src/mcp/file-input";
import sharp from "sharp";

const settings = mcpConfig({ BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_INTEGRATIONS_SECRET: "events-test-key-".repeat(4), BYLINE_MCP_CLIENTS: JSON.stringify([
  { id: "event-client", name: "Event client", allowWrite: true, allowEvents: true, redirectUris: ["https://client.example.test/callback"] },
  { id: "test-client", name: "Test client", allowWrite: true, redirectUris: ["https://client.example.test/callback"] },
  { id: "advanced-client", name: "Advanced client", allowWrite: true, allowPublish: true, allowReporting: true, allowManage: true, redirectUris: ["https://client.example.test/callback"] },
  { id: "poll-client", name: "Poll client", allowWrite: true, allowPolls: true, allowPollResults: true, allowManage: true, redirectUris: ["https://client.example.test/callback"] },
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
async function clientFor(access: string | undefined, modern = true, config = settings) {
  const transport = new StreamableHTTPClientTransport(new URL(settings.resource), {
    requestInit: { headers: access ? { Authorization: `Bearer ${access}` } : {} },
    fetch: (url, init) => handleMcp(payload, new Request(url, init), config)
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
    expect((await beginAuthorization(new Request(`${settings.origin}/mcp/authorize?${query}`), settings, "/admin")).headers.get("location")).toContain("/admin/connected-apps?");
  });

  it("supports ChatGPT CIMD discovery, consent, profile, citations and UI without anonymous newsroom access", async () => {
    const config = mcpConfig({ BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: settings.origin, BYLINE_MCP_CHATGPT: JSON.stringify({ allowWrite: true, allowPublish: true, allowPolls: true, allowPollResults: true }) })!;
    const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
    const originalFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => String(input) === CHATGPT_CLIENT_ID ? Promise.resolve(Response.json({
      client_id: CHATGPT_CLIENT_ID, redirect_uris: [callback], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"],
      token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"]
    })) : originalFetch(input, init));
    const guest = await clientFor(undefined, false, config);
    try {
      expect(await authorizationMetadata(config).json()).toMatchObject({ client_id_metadata_document_supported: true, authorization_response_iss_parameter_supported: true });
      const catalog = (await guest.listTools()).tools;
      expect(catalog.find(t => t.name === "byline_profile")?._meta).toMatchObject({ "openai/profile": true, securitySchemes: [{ type: "oauth2", scopes: ["byline:read"] }] });
      expect(catalog.find(t => t.name === "story_publish")?._meta).toMatchObject({ securitySchemes: [{ scopes: ["byline:read", "byline:write", "byline:publish"] }] });
      expect(catalog.find(t => t.name === "poll_results_get")?._meta).toMatchObject({ ui: { resourceUri: "ui://byline/poll-results.html" } });
      const unavailable = await guest.callTool({ name: "newsroom_today", arguments: {} });
      expect(unavailable.isError).toBe(true);
      expect(unavailable._meta).toHaveProperty("mcp/www_authenticate");
      expect(JSON.stringify(unavailable)).not.toContain("MCP private planning story");
      const resources = await guest.listResources();
      expect(resources.resources).toHaveLength(3);
      const html = await guest.readResource({ uri: "ui://byline/newsroom-dashboard.html" });
      expect(html.contents[0]).toMatchObject({ mimeType: "text/html;profile=mcp-app" });
      expect(JSON.stringify(html)).not.toContain("MCP private planning story");
      const { query, verifier } = oauthParams(CHATGPT_CLIENT_ID, "byline:read byline:write byline:publish byline:polls byline:poll-results");
      query.set("redirect_uri", callback);
      const start = await beginAuthorization(new Request(`${settings.origin}/mcp/authorize?${query}`), config, "/admin");
      expect(start.status).toBe(303);
      const auth = authorization(query, (await resolveClient(config, CHATGPT_CLIENT_ID))!)!;
      const approved = await finishAuthorization(payload, form("/mcp/authorize", new URLSearchParams({ ...auth, ticket: consentTicket(auth, users.writer.id, payload.secret), decision: "approve" }), cookies.writer), config);
      expect(approved.status).toBe(303);
      const location = new URL(approved.headers.get("location")!);
      expect(location.origin + location.pathname).toBe(callback);
      expect(location.searchParams.get("iss")).toBe(settings.origin);
      const token = await exchangeToken(payload, form("/mcp/token", new URLSearchParams({ grant_type: "authorization_code", client_id: CHATGPT_CLIENT_ID, redirect_uri: callback, code: location.searchParams.get("code")!, code_verifier: verifier, resource: settings.resource })), config);
      const issued = await token.json();
      expect(token.status, JSON.stringify(issued)).toBe(200);
      const writer = await clientFor(issued.access_token, false, config);
      try {
        const names = (await writer.listTools()).tools.map(t => t.name);
        expect(names).toContain("story_draft_get");
        expect(names).not.toContain("story_publish");
        expect(names).not.toContain("poll_create");
        const profile = await writer.callTool({ name: "byline_profile", arguments: {} });
        expect(profile.structuredContent).toMatchObject({ id: String(users.writer.id), name: users.writer.name });
        expect(JSON.stringify(profile)).not.toContain(users.writer.email);
        const search = await writer.callTool({ name: "search", arguments: { query: "MCP private planning story" } });
        expect(search.structuredContent).toMatchObject({ results: [{ id: `story:${storyId}`, title: "MCP private planning story", url: `${settings.origin}/admin/collections/stories/${storyId}` }] });
        const fetched = await writer.callTool({ name: "fetch", arguments: { id: `story:${storyId}` } });
        expect(fetched.structuredContent).toMatchObject({ id: `story:${storyId}`, metadata: { planningOnly: true } });
        expect(JSON.stringify(fetched)).not.toContain("CONFIDENTIAL_SOURCE_SENTINEL");
        const assigned = await writer.callTool({ name: "assignments_list", arguments: { view: "all", kind: "story" } });
        expect((assigned.structuredContent as { assignments: Array<{ id: string }> }).assignments.map((row) => row.id)).toContain(`story-${storyId}`);
        expect(JSON.stringify(assigned)).not.toContain("CONFIDENTIAL_SOURCE_SENTINEL");
        const plan = await payload.create({ collection: "event-plans", overrideAccess: true, data: { title: "MCP closed scrimmage", startAt: new Date(Date.now() + 86_400_000).toISOString(), decision: "cover", notes: "MCP_PLAN_NOTES_SENTINEL" } as never });
        const planned = await writer.callTool({ name: "event_plans_list", arguments: { days: 7 } });
        expect((planned.structuredContent as { events: Array<{ key: string; decision: string | null }> }).events).toContainEqual(expect.objectContaining({ key: `plan-${plan.id}`, decision: "cover" }));
        expect(JSON.stringify(planned)).not.toContain("MCP_PLAN_NOTES_SENTINEL");
        const other = await clientFor((await issue("other")).access_token, false);
        try {
          const otherAssigned = await other.callTool({ name: "assignments_list", arguments: { view: "all" } });
          expect((otherAssigned.structuredContent as { assignments: Array<{ id: string }> }).assignments.map((row) => row.id)).not.toContain(`story-${storyId}`);
          const hidden = await other.callTool({ name: "fetch", arguments: { id: `story:${storyId}` } });
          expect(hidden.isError).toBe(true);
          const otherSearch = await other.callTool({ name: "search", arguments: { query: "MCP private planning story" } });
          expect(otherSearch.structuredContent).toEqual({ results: [] });
        } finally { await other.close(); }
      } finally { await writer.close(); }
      const refreshed = await exchangeToken(payload, form("/mcp/token", new URLSearchParams({ grant_type: "refresh_token", client_id: CHATGPT_CLIENT_ID, refresh_token: issued.refresh_token })), config);
      const next = await refreshed.json();
      expect(refreshed.status, JSON.stringify(next)).toBe(200);
      const reconnected = await clientFor(next.access_token, false, config);
      try { expect((await reconnected.callTool({ name: "byline_profile", arguments: {} })).structuredContent).toMatchObject({ id: String(users.writer.id) }); }
      finally { await reconnected.close(); }
    } finally { await guest.close(); vi.unstubAllGlobals(); }
  });

  it("requires authorized browser consent, exact redirect and one-time PKCE code", async () => {
    const { query } = oauthParams();
    const approval = approveParams("writer", query);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval, cookies.other), settings)).status).toBe(400);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval, cookies.writer, "https://evil.example.test"), settings)).status).toBe(403);
    expect((await finishAuthorization(payload, form("/mcp/authorize", approval, cookies.writer, "null"), settings)).status).toBe(403);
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
        expect(catalog.tools.map((row) => row.name).sort()).toEqual(["appointment_get", "appointments_list", "assignment_get", "assignments_list", "byline_identity", "byline_profile", "collection_get", "collections_list", "event_plan_get", "event_plans_list", "fetch", "meeting_get", "meetings_list", "newsroom_schedule", "newsroom_search", "newsroom_today", "production_get", "production_list", "search", "sections_list", "staff_list", "stories_list", "stories_search", "story_get", "task_get", "tasks_list", "topics_list"]);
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

  it("suggests, edits and decides on exact passages, before and after a story is written together", async () => {
    const writer = await clientFor((await issue("writer", "test-client", MCP_READ_WRITE)).access_token);
    const participant = await clientFor((await issue("participant", "test-client", MCP_READ_WRITE)).access_token);
    const other = await clientFor((await issue("other", "test-client", MCP_READ_WRITE)).access_token);
    const reader = await clientFor((await issue("writer")).access_token);
    const invoke = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await invoke(client, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    const refused = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await invoke(client, name, args);
      expect(response.isError, JSON.stringify(response)).toBe(true);
      return response.structuredContent as { status: number; conflict?: Record<string, unknown> };
    };
    const request = () => ({ requestId: randomUUID() });
    const story = await payload.create({ collection: "stories", draft: true, data: { headline: "Passage tools", body: plainTextToLexical("The council met on Tuesday.\n\nNobody spoke.\n\nIt adjourned at nine.") as never, contributors: [users.writer.linkedPerson as number] }, user: users.writer, overrideAccess: false });
    const storyId = story.id;
    await payload.create({ collection: "tasks", data: { title: "Read it", story: storyId, assignees: [users.participant.id], state: "open", priority: "normal" }, user: users.admin, overrideAccess: false });
    try {
      const names = (await reader.listTools()).tools.map((row) => row.name);
      for (const name of ["story_passages_get", "story_versions_compare", "story_suggestions_list", "story_suggestions_create", "story_passages_edit", "story_suggestions_decide"]) expect(names).not.toContain(name);

      // Not written together: exact edits work, suggestions wait until it is.
      const first = await ok(writer, "story_passages_get", { storyId });
      expect(first).toMatchObject({ writtenTogether: false, canEdit: true, canSuggest: false, total: 3 });
      const [tuesday, nobody, nine] = first.passages;
      const replace = { ...request(), storyId, expectedRevision: first.revision, edits: [{ passage: nobody.id, original: nobody.text, text: "Nobody spoke for long." }] };
      const edited = await ok(writer, "story_passages_edit", replace);
      expect(edited).toMatchObject({ changed: true, savedAs: "draft", replayed: false });
      expect(await ok(writer, "story_passages_edit", replace)).toMatchObject({ revision: edited.revision, replayed: true });
      expect((await refused(writer, "story_passages_edit", { ...replace, ...request() })).conflict).toEqual({ code: "stale_revision", revision: edited.revision });
      expect(await refused(participant, "story_passages_edit", { ...replace, ...request(), expectedRevision: edited.revision })).toMatchObject({ status: 403 });
      expect((await refused(writer, "story_suggestions_create", { ...request(), storyId, title: "Too soon", expectedRevision: edited.revision, edits: [{ passage: tuesday.id, original: tuesday.text, text: "The council met on Monday." }] })).conflict).toEqual({ code: "not_shared" });

      process.env.BYLINE_COLLABORATION = "on";
      const before = await ok(participant, "story_passages_get", { storyId });
      expect(before).toMatchObject({ canEdit: false, canSuggest: true, revision: edited.revision });
      // Read before anyone opened it together; suggesting opens it, and those passages are still understood.
      const proposal = await ok(participant, "story_suggestions_create", { ...request(), storyId, title: "Correct the day", note: "The minutes say Monday.", expectedRevision: before.revision, edits: [
        { passage: before.passages[0].id, original: before.passages[0].text, text: "The council met on Monday.", note: "Minutes, page 1" },
        { after: before.passages[2].id, insert: "The next meeting is in March." }
      ] });
      expect(proposal).toMatchObject({ draftChanged: false });
      expect(proposal.suggestionIds).toHaveLength(2);
      expect(JSON.stringify(proposal)).not.toContain("Monday");
      const shared = await ok(writer, "story_passages_get", { storyId });
      expect(shared).toMatchObject({ writtenTogether: true, revision: before.revision });
      expect(shared.passages[0].text).toBe("The council met on Tuesday.");
      const listed = await ok(writer, "story_suggestions_list", { storyId });
      expect(listed.suggestions[0]).toMatchObject({ change: "The council met on [-Tuesday-]{+Monday+}.", author: "participant", note: "Minutes, page 1", canDecide: true, changeset: { title: "Correct the day" } });
      expect(listed.suggestions[0].app).toBeTruthy();
      expect(await refused(participant, "story_suggestions_decide", { ...request(), storyId, ids: proposal.suggestionIds, decision: "accept", expectedRevision: shared.revision })).toMatchObject({ status: 403 });

      // The words an edit quotes have to be there exactly, and it is told what is.
      expect((await refused(writer, "story_passages_edit", { ...request(), storyId, expectedRevision: shared.revision, edits: [{ passage: shared.passages[2].id, original: nine.text.replace("nine", "ten"), text: "It adjourned at eleven." }] })).conflict).toEqual({ code: "original_changed", passage: shared.passages[2].id, current: nine.text });
      const [day, meeting] = proposal.suggestionIds;
      // Someone with no access learns nothing, not even that the draft changed.
      const outside = await refused(other, "story_suggestions_decide", { ...request(), storyId, ids: [day], decision: "accept", expectedRevision: first.revision });
      expect(outside.status).toBe(403);
      expect(outside.conflict).toBeUndefined();
      const decided = await ok(writer, "story_suggestions_decide", { ...request(), storyId, ids: [day], decision: "accept", expectedRevision: shared.revision });
      expect(decided.outcomes).toEqual([{ id: day, result: "accepted" }]);
      expect((await refused(writer, "story_suggestions_decide", { ...request(), storyId, ids: [meeting], decision: "accept", expectedRevision: shared.revision })).conflict).toMatchObject({ code: "stale_revision" });
      await ok(writer, "story_suggestions_decide", { ...request(), storyId, ids: [meeting], decision: "reject", expectedRevision: decided.revision });
      expect((await ok(writer, "story_suggestions_list", { storyId, status: "decided" })).suggestions.map((entry: { status: string }) => entry.status).sort()).toEqual(["accepted", "rejected"]);

      // The older whole-draft tools reach a shared draft too.
      const draft = await ok(writer, "story_draft_get", { id: storyId });
      expect(draft.bodyText).toContain("The council met on Monday.");
      const appended = await ok(writer, "story_draft_update", { ...request(), id: storyId, expectedRevision: draft.revision, patch: { deck: "A short meeting.", body: { mode: "append", text: "Added at the end." } } });
      expect(await ok(writer, "story_draft_get", { id: storyId })).toMatchObject({ revision: appended.revision, deck: "A short meeting." });
      const now = await ok(writer, "story_passages_get", { storyId });
      expect(now.passages.map((entry: { text: string }) => entry.text)).toEqual(["The council met on Monday.", "Nobody spoke for long.", "It adjourned at nine.", "Added at the end."]);
      expect(now.passages[1].id).toBe(shared.passages[1].id);

      const history = await ok(writer, "story_history_list", { id: storyId });
      const compared = await ok(writer, "story_versions_compare", { storyId, from: String(history.versions.at(-1).id), to: "current" });
      expect(compared.fields).toMatchObject([{ field: "deck", after: "A short meeting." }]);
      expect(compared.passages.map((entry: { change: string }) => entry.change)).toEqual(["changed", "changed", "added"]);
      for (const name of ["story_passages_get", "story_versions_compare", "story_suggestions_list"]) expect(await refused(other, name, { storyId, ...(name === "story_versions_compare" ? { from: "current", to: "current" } : {}) })).toMatchObject({ status: 403 });
      expect((await payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0 }))._status).toBe("draft");
    } finally {
      delete process.env.BYLINE_COLLABORATION;
      await writer.close(); await participant.close(); await other.close(); await reader.close();
    }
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

  it("uses native meetings, projects and assignment actions with scopes, revisions and replay safety", async () => {
    const admin = await clientFor((await issue("admin", "advanced-client", `${MCP_READ_WRITE} ${MCP_REPORTING_SCOPE}`)).access_token);
    const attendee = await clientFor((await issue("participant", "advanced-client", `${MCP_READ_WRITE} ${MCP_REPORTING_SCOPE}`)).access_token);
    const other = await clientFor((await issue("writer", "test-client", MCP_READ_WRITE)).access_token);
    const reader = await clientFor((await issue("participant")).access_token);
    const invoke = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await invoke(client, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    const request = () => ({ requestId: randomUUID() });
    try {
      const readTools = (await reader.listTools()).tools.map((tool) => tool.name);
      expect(readTools).toEqual(expect.arrayContaining(["meetings_list", "meeting_get", "assignment_get", "collection_get"]));
      expect(readTools).not.toContain("meeting_notes_get");
      expect(readTools).not.toContain("project_decisions_list");
      const attendeeTools = (await attendee.listTools()).tools.map((tool) => tool.name);
      expect(attendeeTools).toEqual(expect.arrayContaining(["meeting_notes_get", "meeting_action_item_add", "assignment_action", "project_decisions_list"]));
      expect(attendeeTools).not.toContain("meeting_create");
      expect(attendeeTools).not.toContain("meeting_update");
      expect(attendeeTools).not.toContain("meeting_schedule_next");
      expect((await other.listTools()).tools.map((tool) => tool.name)).not.toContain("meeting_notes_update");

      const create = { ...request(), title: "MCP budget meeting", startAt: "2026-12-08T15:00:00-05:00", series: "mcp-budget", attendeeIds: [users.participant.id] };
      const meeting = await ok(admin, "meeting_create", create);
      expect(await ok(admin, "meeting_create", create)).toMatchObject({ id: meeting.id, replayed: true });
      const meetingList = await ok(reader, "meetings_list", { from: "2026-12-08", to: "2026-12-08", series: "mcp-budget", limit: 1 });
      expect(meetingList.meetings).toMatchObject([{ id: meeting.id, startAt: "2026-12-08T20:00:00.000Z" }]);
      expect((await invoke(reader, "meetings_list", { from: "2026-01-01", to: "2026-12-31" })).isError).toBe(true);
      expect(await ok(attendee, "meeting_get", { id: meeting.id })).toMatchObject({ meeting: { id: meeting.id, can: { edit: false, notes: true, addItems: true } }, decisionCount: 0 });
      const notes = await ok(attendee, "meeting_notes_update", { ...request(), id: meeting.id, expectedUpdatedAt: meeting.updatedAt, notes: "MCP_MEETING_PRIVATE_SENTINEL" });
      expect(JSON.stringify(notes)).not.toContain("MCP_MEETING_PRIVATE_SENTINEL");
      expect((await invoke(admin, "meeting_update", { ...request(), id: meeting.id, expectedUpdatedAt: meeting.updatedAt, patch: { status: "held" } })).isError).toBe(true);
      const decision = await ok(attendee, "meeting_decision_add", { ...request(), id: meeting.id, expectedUpdatedAt: notes.updatedAt, text: "MCP_MEETING_DECISION_SENTINEL" });
      expect(decision.decisionId).toBeTruthy();
      expect(JSON.stringify(decision)).not.toContain("MCP_MEETING_DECISION_SENTINEL");
      expect(await ok(attendee, "meeting_notes_get", { id: meeting.id })).toMatchObject({ notes: "MCP_MEETING_PRIVATE_SENTINEL", decisions: [{ id: decision.decisionId, text: "MCP_MEETING_DECISION_SENTINEL" }] });
      expect(JSON.stringify(await ok(reader, "meeting_get", { id: meeting.id }))).not.toMatch(/MCP_MEETING_(PRIVATE|DECISION)_SENTINEL/);
      expect((await invoke(other, "meeting_action_item_add", { ...request(), id: meeting.id, expectedUpdatedAt: decision.updatedAt, title: "Not an attendee" })).isError).toBe(true);
      expect((await invoke(attendee, "meeting_action_item_add", { ...request(), id: meeting.id, expectedUpdatedAt: decision.updatedAt, title: "Cannot assign others", assigneeId: users.writer.id })).isError).toBe(true);
      const item = { ...request(), id: meeting.id, expectedUpdatedAt: decision.updatedAt, title: "MCP follow-up task", dueAt: "2026-12-10T12:00:00-05:00" };
      const created = await ok(attendee, "meeting_action_item_add", item);
      expect(await ok(attendee, "meeting_action_item_add", item)).toMatchObject({ taskId: created.taskId, replayed: true });
      expect(await ok(attendee, "task_get", { id: created.taskId })).toMatchObject({ meetingId: meeting.id, assigneeIds: [users.participant.id] });
      expect(await ok(attendee, "tasks_list", { meetingId: meeting.id })).toMatchObject({ total: 1 });
      const next = await ok(admin, "meeting_schedule_next", { ...request(), id: meeting.id, expectedUpdatedAt: decision.updatedAt });
      expect(await ok(attendee, "meeting_get", { id: next.id })).toMatchObject({ agenda: { carriedForward: [{ id: created.taskId }] } });

      const assignment = (await ok(attendee, "assignment_get", { id: created.assignmentId })).assignment;
      expect(assignment).toMatchObject({ source: "task", recordId: created.taskId, actionable: true, can: { acknowledge: true, assign: true } });
      expect(await ok(attendee, "assignments_list", { search: "MCP follow-up task", view: "mine" })).toMatchObject({ total: 1, assignments: [{ id: created.assignmentId }] });
      // A meeting action item is an ordinary task: the creator can manage it,
      // but an unrelated staff member cannot.
      expect((await invoke(other, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: assignment.updatedAt, action: "assign", assigneeId: users.writer.id })).isError).toBe(true);
      const delegated = await ok(admin, "meeting_action_item_add", { ...request(), id: meeting.id, expectedUpdatedAt: decision.updatedAt, title: "Editor delegated action item", assigneeId: users.participant.id });
      const delegatedRow = (await ok(attendee, "assignment_get", { id: delegated.assignmentId })).assignment;
      expect(delegatedRow.can.assign).toBe(false);
      expect((await invoke(attendee, "assignment_action", { ...request(), id: delegatedRow.id, expectedUpdatedAt: delegatedRow.updatedAt, action: "assign", assigneeId: users.writer.id })).isError).toBe(true);
      const ack = await ok(attendee, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: assignment.updatedAt, action: "acknowledge" });
      expect((await ok(attendee, "assignment_get", { id: assignment.id })).assignment.acknowledgedIds).toContain(users.participant.id);
      expect((await invoke(attendee, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: assignment.updatedAt, action: "complete" })).isError).toBe(true);
      const blocked = await ok(attendee, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: ack.updatedAt, action: "block", reason: "Waiting for a quote" });
      expect((await ok(attendee, "assignment_get", { id: assignment.id })).assignment.state).toBe("blocked");
      const completed = await ok(attendee, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: blocked.updatedAt, action: "complete" });
      expect((await ok(attendee, "assignment_get", { id: assignment.id })).assignment.state).toBe("done");
      await ok(attendee, "assignment_action", { ...request(), id: assignment.id, expectedUpdatedAt: completed.updatedAt, action: "reopen" });
      expect((await ok(attendee, "assignment_get", { id: assignment.id })).assignment.state).toBe("todo");

      const reassigned = await ok(admin, "assignment_action", { ...request(), id: delegatedRow.id, expectedUpdatedAt: delegatedRow.updatedAt, action: "assign", assigneeId: users.writer.id });
      expect(await ok(admin, "task_get", { id: delegated.taskId })).toMatchObject({ assigneeIds: [users.writer.id], updatedAt: reassigned.updatedAt });
      const appointment = await ok(admin, "appointment_create", { ...request(), storyId, title: "MCP appointment action", kind: "interview", assigneeIds: [users.participant.id], timing: { scheduleMode: "unscheduled" } });
      const appointmentRow = (await ok(attendee, "assignment_get", { id: `appointment-${appointment.appointmentId}` })).assignment;
      await ok(attendee, "assignment_action", { ...request(), id: appointmentRow.id, expectedUpdatedAt: appointmentRow.updatedAt, action: "complete" });
      expect(await ok(admin, "appointment_get", { id: appointment.appointmentId })).toMatchObject({ status: "completed" });
      const production = await ok(admin, "production_create", { ...request(), storyId, title: "MCP production action", type: "photo", assigneeIds: [users.participant.id] });
      const productionRow = (await ok(attendee, "assignment_get", { id: `production-${production.assignmentId}` })).assignment;
      await ok(attendee, "assignment_action", { ...request(), id: productionRow.id, expectedUpdatedAt: productionRow.updatedAt, action: "complete" });
      expect(await ok(admin, "production_get", { id: production.assignmentId })).toMatchObject({ status: "uploaded" });
      const storyRow = (await ok(admin, "assignment_get", { id: `story-${storyId}` })).assignment;
      expect(storyRow.actionable).toBe(false);
      expect((await invoke(admin, "assignment_action", { ...request(), id: storyRow.id, expectedUpdatedAt: storyRow.updatedAt, action: "complete" })).isError).toBe(true);

      const project = await ok(admin, "collection_create", { ...request(), name: "MCP milestone project", type: "project" });
      const milestone = { ...request(), id: project.id, expectedUpdatedAt: project.updatedAt, patch: { label: "Finish interviews", day: "2026-12-11" } };
      const saved = await ok(admin, "project_milestone_save", milestone);
      expect(saved.milestoneId).toBeTruthy();
      expect(await ok(admin, "project_milestone_save", milestone)).toMatchObject({ milestoneId: saved.milestoneId, replayed: true });
      expect((await invoke(admin, "project_milestone_save", { ...request(), id: project.id, milestoneId: saved.milestoneId, expectedUpdatedAt: project.updatedAt, patch: { done: true } })).isError).toBe(true);
      expect((await invoke(other, "project_milestone_save", { ...request(), id: project.id, milestoneId: saved.milestoneId, expectedUpdatedAt: saved.updatedAt, patch: { done: true } })).isError).toBe(true);
      const done = await ok(admin, "project_milestone_save", { ...request(), id: project.id, milestoneId: saved.milestoneId, expectedUpdatedAt: saved.updatedAt, patch: { done: true } });
      const privateDecision = await ok(admin, "project_decision_add", { ...request(), id: project.id, expectedUpdatedAt: done.updatedAt, text: "MCP_PROJECT_DECISION_SENTINEL" });
      expect(privateDecision.decisionId).toBeTruthy();
      expect(JSON.stringify(privateDecision)).not.toContain("MCP_PROJECT_DECISION_SENTINEL");
      expect(await ok(admin, "project_decisions_list", { id: project.id })).toMatchObject({ decisions: [{ id: privateDecision.decisionId, text: "MCP_PROJECT_DECISION_SENTINEL" }] });
      const publicToNewsroom = await ok(reader, "collection_get", { id: project.id });
      expect(publicToNewsroom).toMatchObject({ milestones: [{ id: saved.milestoneId, done: true }], decisionCount: 1 });
      expect(JSON.stringify(publicToNewsroom)).not.toContain("MCP_PROJECT_DECISION_SENTINEL");
      expect(await ok(reader, "collections_list", { search: "MCP milestone project", type: "project" })).toMatchObject({ total: 1 });
    } finally { await Promise.all([admin.close(), attendee.close(), other.close(), reader.close()]); }
  });

  it("plans public and private events through native coverage permissions, revisions and reporting scopes", async () => {
    const admin = await clientFor((await issue("admin", "advanced-client", `${MCP_READ_WRITE} ${MCP_REPORTING_SCOPE} ${MCP_MANAGE_SCOPE}`)).access_token);
    const lead = await clientFor((await issue("writer", "test-client", MCP_READ_WRITE)).access_token);
    const leadReporting = await clientFor((await issue("writer", "advanced-client", `${MCP_READ_WRITE} ${MCP_REPORTING_SCOPE}`)).access_token);
    const other = await clientFor((await issue("other", "test-client", MCP_READ_WRITE)).access_token);
    const reader = await clientFor((await issue("other")).access_token);
    const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const result = await call(client, name, args);
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      return result.structuredContent as Record<string, any>;
    };
    const request = () => ({ requestId: randomUUID() });
    const first = "2026-12-15T20:00:00.000Z";
    const second = "2026-12-17T20:00:00.000Z";
    const third = "2026-12-18T20:00:00.000Z";
    try {
      const leadTools = (await lead.listTools()).tools.map((tool) => tool.name);
      expect(leadTools).toContain("event_plan_output_save");
      for (const name of ["event_plan_create", "event_plan_update", "event_plan_notes_get", "event_plan_notes_update", "event_plan_acknowledge_change", "event_plan_delete", "event_plan_output_remove"]) expect(leadTools).not.toContain(name);
      const reportingTools = (await leadReporting.listTools()).tools.map((tool) => tool.name);
      expect(reportingTools).toEqual(expect.arrayContaining(["event_plan_notes_get", "event_plan_notes_update", "event_plan_output_note_update", "event_plan_output_remove"]));
      expect(reportingTools).not.toContain("event_plan_delete");
      expect((await admin.listTools()).tools.map((tool) => tool.name)).toContain("event_plan_delete");

      const event = await payload.create({ collection: "events", data: { title: "MCP public coverage event", slug: "mcp-public-coverage-event", startAt: first, eventStatus: "scheduled", _status: "published" } });
      const draft = await payload.create({ collection: "events", draft: true, data: { title: "MCP unpublished event", slug: "mcp-unpublished-event", startAt: first } });
      const project = await ok(admin, "collection_create", { ...request(), name: "MCP planning project", type: "project" });
      const unplanned = await ok(reader, "event_plan_get", { key: `event-${event.id}` });
      expect(unplanned).toMatchObject({ eventId: event.id, planId: null, decision: null, can: { plan: false } });
      expect((await call(reader, "event_plan_get", { key: `event-${draft.id}` })).isError).toBe(true);
      expect((await call(admin, "event_plan_create", { ...request(), eventId: draft.id })).isError).toBe(true);
      expect((await call(admin, "event_plan_create", { ...request(), eventId: event.id, startAt: second })).isError).toBe(true);
      expect(await ok(reader, "event_plans_list", { from: "2026-12-15", to: "2026-12-15", decision: "unplanned" })).toMatchObject({ events: [expect.objectContaining({ eventId: event.id })] });
      expect((await call(reader, "event_plans_list", { from: "2026-01-01", to: "2026-12-31" })).isError).toBe(true);
      const create = { ...request(), eventId: event.id, decision: "cover", leadId: users.writer.id, projectId: project.id };
      const plan = await ok(admin, "event_plan_create", create);
      expect(await ok(admin, "event_plan_create", create)).toMatchObject({ planId: plan.planId, replayed: true });
      expect((await call(admin, "event_plan_create", { ...create, ...request() })).isError).toBe(true);
      expect((await call(admin, "event_plan_update", { ...request(), id: plan.planId, expectedUpdatedAt: plan.updatedAt, patch: { startAt: second } })).isError).toBe(true);
      expect(await ok(lead, "event_plans_list", { from: "2026-12-15", to: "2026-12-15", projectId: project.id, leadId: users.writer.id, decision: "cover", limit: 1 })).toMatchObject({ total: 1, events: [{ planId: plan.planId, updatedAt: plan.updatedAt }] });
      const hiddenStory = await payload.create({ collection: "stories", draft: true, data: { headline: "MCP_HIDDEN_OUTPUT_STORY_SENTINEL", contributors: [users.other.linkedPerson as number] }, user: users.other, overrideAccess: false });
      const firstOutput = await ok(admin, "event_plan_output_save", { ...request(), id: plan.planId, expectedUpdatedAt: plan.updatedAt, kind: "recap", storyId: hiddenStory.id });
      expect(firstOutput.outputId).toBeTruthy();
      const note = await ok(admin, "event_plan_output_note_update", { ...request(), id: plan.planId, expectedUpdatedAt: firstOutput.updatedAt, outputId: firstOutput.outputId, note: "MCP_OUTPUT_NOTE_SENTINEL" });
      expect(JSON.stringify(note)).not.toContain("MCP_OUTPUT_NOTE_SENTINEL");
      const notes = await ok(leadReporting, "event_plan_notes_update", { ...request(), id: plan.planId, expectedUpdatedAt: note.updatedAt, notes: "MCP_PRIVATE_PLAN_SENTINEL" });
      expect(JSON.stringify(notes)).not.toContain("MCP_PRIVATE_PLAN_SENTINEL");
      const detail = await ok(lead, "event_plan_get", { key: plan.key });
      expect(detail).toMatchObject({ can: { edit: false, editOutputs: true }, outputs: [{ id: firstOutput.outputId, storyId: null, storyTitle: null, linkedStory: true }] });
      expect(JSON.stringify(detail)).not.toMatch(/MCP_(OUTPUT_NOTE|PRIVATE_PLAN|HIDDEN_OUTPUT_STORY)_SENTINEL/);
      expect((await call(lead, "event_plan_output_save", { ...request(), id: plan.planId, expectedUpdatedAt: notes.updatedAt, kind: "photos", storyId: hiddenStory.id })).isError).toBe(true);
      expect((await call(other, "event_plan_output_save", { ...request(), id: plan.planId, expectedUpdatedAt: notes.updatedAt, kind: "photos" })).isError).toBe(true);
      const save = { ...request(), id: plan.planId, expectedUpdatedAt: notes.updatedAt, kind: "preview", storyId };
      const output = await ok(lead, "event_plan_output_save", save);
      expect(await ok(lead, "event_plan_output_save", save)).toMatchObject({ outputId: output.outputId, replayed: true });
      expect((await call(lead, "event_plan_output_save", { ...request(), id: plan.planId, expectedUpdatedAt: notes.updatedAt, kind: "social" })).isError).toBe(true);
      const edit = await ok(lead, "event_plan_output_save", { ...request(), id: plan.planId, expectedUpdatedAt: output.updatedAt, outputId: output.outputId, kind: "live" });
      const privateNotes = await ok(admin, "event_plan_notes_get", { key: plan.key });
      expect(privateNotes).toMatchObject({ notes: "MCP_PRIVATE_PLAN_SENTINEL", outputs: [{ id: firstOutput.outputId, storyId: hiddenStory.id, note: "MCP_OUTPUT_NOTE_SENTINEL" }, { id: output.outputId, kind: "live", storyId }] });
      expect(edit.updatedAt).toBe(privateNotes.updatedAt);
      const changed = await ok(admin, "event_plan_update", { ...request(), id: plan.planId, expectedUpdatedAt: edit.updatedAt, patch: { decision: "skip" } });
      const appointment = await ok(admin, "appointment_create", { ...request(), storyId, kind: "interview", title: "MCP event appointment", assigneeIds: [users.writer.id], timing: { scheduleMode: "exact", startAt: first } });
      await payload.update({ collection: "events", id: event.id, data: { startAt: second } });
      const moved = await ok(admin, "event_plan_get", { key: plan.key });
      expect(moved).toMatchObject({ decision: "skip", startAt: second, changed: { moved: true, previousStartAt: first }, affectedAppointments: [{ id: appointment.appointmentId }] });
      expect(await ok(admin, "event_plans_list", { from: "2026-12-15", to: "2026-12-15", changedOnly: true })).toMatchObject({ events: [{ planId: plan.planId }] });
      await payload.update({ collection: "events", id: event.id, data: { startAt: third } });
      expect(await call(admin, "event_plan_acknowledge_change", { ...request(), id: plan.planId, expectedUpdatedAt: changed.updatedAt, expectedStartAt: second, expectedCancelled: false })).toMatchObject({ isError: true, structuredContent: { status: 409 } });
      const ack = await ok(admin, "event_plan_acknowledge_change", { ...request(), id: plan.planId, expectedUpdatedAt: changed.updatedAt, expectedStartAt: third, expectedCancelled: false });
      expect(await ok(admin, "event_plan_get", { key: plan.key })).toMatchObject({ startAt: third, changed: null });
      expect(await ok(admin, "appointment_get", { id: appointment.appointmentId })).toMatchObject({ startAt: first });
      await payload.update({ collection: "events", id: event.id, data: { eventStatus: "canceled" } });
      const cancelled = await ok(admin, "event_plan_get", { key: plan.key });
      expect(cancelled).toMatchObject({ cancelled: true, changed: { cancelled: true } });
      const ackCancel = await ok(admin, "event_plan_acknowledge_change", { ...request(), id: plan.planId, expectedUpdatedAt: ack.updatedAt, expectedStartAt: third, expectedCancelled: true });
      expect(await ok(admin, "event_plan_get", { key: plan.key })).toMatchObject({ cancelled: true, changed: null });
      const removed = await ok(leadReporting, "event_plan_output_remove", { ...request(), id: plan.planId, expectedUpdatedAt: ackCancel.updatedAt, outputId: output.outputId, confirm: "remove output" });
      expect(await ok(admin, "event_plan_get", { key: plan.key })).toMatchObject({ outputs: [{ id: firstOutput.outputId }] });
      expect(await ok(admin, "story_get", { id: storyId })).toBeTruthy();
      const deleted = await ok(admin, "event_plan_delete", { ...request(), id: plan.planId, expectedUpdatedAt: removed.updatedAt, confirm: "remove plan" });
      expect(deleted.deleted).toBe(plan.planId);
      expect(await ok(admin, "event_plan_get", { key: `event-${event.id}` })).toMatchObject({ eventId: event.id, planId: null, cancelled: true });

      const privatePlan = await ok(admin, "event_plan_create", { ...request(), title: "MCP private coverage event", startAt: "2026-12-16T14:00:00-05:00", decision: "undecided", leadId: users.writer.id });
      const rescheduled = await ok(admin, "event_plan_update", { ...request(), id: privatePlan.planId, expectedUpdatedAt: privatePlan.updatedAt, patch: { startAt: "2026-12-16T15:00:00-05:00", endAt: "2026-12-16T16:00:00-05:00", location: "Newsroom", decision: "cover" } });
      expect(await ok(reader, "event_plan_get", { key: privatePlan.key })).toMatchObject({ private: true, eventId: null, startAt: "2026-12-16T20:00:00.000Z", location: "Newsroom", updatedAt: rescheduled.updatedAt });
      expect(await ok(reader, "event_plans_list", { from: "2026-12-16", to: "2026-12-16", private: true, leadId: users.writer.id })).toMatchObject({ total: 1, events: [{ planId: privatePlan.planId }] });
      expect((await payload.find({ collection: "events", where: { title: { equals: "MCP private coverage event" } }, overrideAccess: true })).totalDocs).toBe(0);
    } finally { await Promise.all([admin.close(), lead.close(), leadReporting.close(), other.close(), reader.close()]); }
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


  it("keeps elevated capabilities separate and cannot escalate them by refresh", async () => {
    const scopes = [MCP_READ_WRITE, MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_MANAGE_SCOPE].join(" ");
    expect(authorization(oauthParams("test-client", scopes).query, settings)).toBeNull();
    expect(authorization(oauthParams("advanced-client", "byline:read byline:publish").query, settings)).toBeNull();
    const ordinary = await issue("admin", "advanced-client", MCP_READ_WRITE);
    const escalation = new URLSearchParams({ grant_type: "refresh_token", client_id: "advanced-client", refresh_token: ordinary.refresh_token, scope: scopes });
    expect((await exchangeToken(payload, form("/mcp/token", escalation), settings)).status).toBe(400);
    const token = await issue("admin", "advanced-client", scopes);
    const client = await clientFor(token.access_token);
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      for (const name of ["story_publish", "reporting_notes_list", "story_trash", "collection_delete", "story_live_post", "story_review_decide"]) expect(names).toContain(name);
      const restriction = { ...settings, clients: settings.clients.map((c) => ({ ...c, allowPublish: false })) };
      expect((await handleMcp(payload, rpc(token.access_token), restriction)).status).toBe(401);
      const refresh = new URLSearchParams({ grant_type: "refresh_token", client_id: "advanced-client", refresh_token: token.refresh_token, scope: MCP_READ_WRITE });
      const response = await exchangeToken(payload, form("/mcp/token", refresh), settings);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.scope).toBe(MCP_READ_WRITE);
      const reduced = await clientFor(body.access_token);
      try {
        const names = (await reduced.listTools()).tools.map((t) => t.name);
        for (const name of ["story_publish", "reporting_notes_list", "story_trash"]) expect(names).not.toContain(name);
      } finally { await reduced.close(); }
    } finally { await client.close(); }
  });

  it("uses native publishing, scheduling, reporting confidentiality and collection mutations", async () => {
    const scopes = [MCP_READ_WRITE, MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_MANAGE_SCOPE].join(" ");
    const client = await clientFor((await issue("admin", "advanced-client", scopes)).access_token);
    const writer = await clientFor((await issue("writer", "advanced-client", scopes)).access_token);
    const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (name: string, args: Record<string, unknown>) => {
      const response = await call(name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    const request = () => ({ requestId: randomUUID() });
    try {
      const section = await payload.create({ collection: "sections", data: { name: "News", slug: "news" } });
      const pitch = await ok("story_create", { ...request(), title: "Advanced publication draft", sectionId: section.id, writerIds: [users.writer.id] });
      const id = pitch.storyId;
      const draft = await ok("story_draft_get", { id });
      await ok("story_draft_update", { ...request(), id, expectedRevision: draft.revision, patch: { headline: "Prepared for publication", body: { mode: "replace", text: "Original newsroom reporting." } } });
      const ready = await ok("story_readiness", { id });
      expect(ready.revision).not.toBe(draft.revision);
      expect((await call("story_publish", { ...request(), id, expectedRevision: draft.revision, confirmedPath: ready.proposedPath, confirm: "publish" })).isError).toBe(true);
      await expect(writer.callTool({ name: "story_publish", arguments: { ...request(), id, expectedRevision: ready.revision, confirmedPath: ready.proposedPath, confirm: "publish" } })).rejects.toThrow("Tool story_publish not found");
      const identity = await ok("byline_identity", {});
      const at = publicationLocalMinute(new Date(Date.now() + 86400000), identity.timezone);
      const schedule = await ok("story_schedule_publication", { ...request(), id, expectedRevision: ready.revision, at, expected: null, confirm: "change publication schedule" });
      expect(schedule.scheduledAt).toBeTruthy();
      const scheduled = await ok("story_readiness", { id });
      expect(scheduled.scheduledAt).toBe(schedule.scheduledAt);
      await ok("story_schedule_publication", { ...request(), id, expectedRevision: scheduled.revision, at: null, expected: schedule.scheduledAt, confirm: "change publication schedule" });
      await ok("story_publish", { ...request(), id, expectedRevision: ready.revision, confirmedPath: ready.proposedPath, confirm: "publish" });
      expect((await payload.findByID({ collection: "stories", id, draft: false })).headline).toBe("Prepared for publication");
      const distribution = await ok("story_distribution_get", { storyId: id });
      expect(distribution.items.length).toBeGreaterThan(0);
      const item = await ok("distribution_get", { id: distribution.items[0].id });
      await ok("distribution_update", { ...request(), id: item.id, expectedUpdatedAt: item.updatedAt, patch: { note: "Coordinate with the copy desk" }, confirm: "change distribution" });
      const frontPage = (await ok("front_page_get", {})).frontPage;
      const placement = await ok("front_page_place", { ...request(), expectedUpdatedAt: frontPage.draft?.updatedAt ?? null, expectedActiveId: frontPage.active?.id ?? null, slot: frontPage.slots[0].id, storyId: id });
      expect(placement.draftId).toBeTruthy();
      expect((await call("front_page_publish", { ...request(), expectedUpdatedAt: null, expectedActiveId: frontPage.active?.id ?? null, confirm: "publish front page" })).isError).toBe(true);
      await ok("front_page_publish", { ...request(), expectedUpdatedAt: placement.updatedAt, expectedActiveId: frontPage.active?.id ?? null, confirm: "publish front page" });
      expect((await ok("front_page_get", {})).frontPage.active.placements[frontPage.slots[0].id]).toBe(id);
      const note = await ok("reporting_note_create", { ...request(), storyId: id, text: "Private administrator reporting", confidential: true });
      const own = await ok("reporting_notes_list", { storyId: id });
      expect(own.notes.map((n: any) => n.id)).toContain(note.id);
      const visible = await writer.callTool({ name: "reporting_notes_list", arguments: { storyId: id } });
      expect(JSON.stringify(visible)).not.toContain("Private administrator reporting");
      const collection = await ok("collection_create", { ...request(), name: "Advanced coverage", type: "project" });
      await ok("collection_story_link", { ...request(), id: collection.id, storyId: id, expectedUpdatedAt: collection.updatedAt, linked: true });
      const linked = await ok("collection_get", { id: collection.id });
      expect(linked.collection.storyIds).toContain(id);
      const task = await ok("task_create", { ...request(), collectionId: collection.id, title: "Coordinate coverage" });
      expect((await ok("task_get", { id: task.taskId })).collectionId).toBe(collection.id);
      const plan = await ok("story_resources_list", { storyId: id });
      await ok("story_resource_save", { ...request(), storyId: id, expectedRevision: plan.revision, label: "Research", url: "https://example.test/reference", purpose: "research" });
      expect((await ok("story_resources_list", { storyId: id })).resources[0].url).toBe("https://example.test/reference");
      const current = await ok("story_readiness", { id });
      await ok("story_unpublish", { ...request(), id, expectedRevision: current.revision, confirm: "unpublish" });
      expect((await payload.findByID({ collection: "stories", id, draft: false }))._status).toBe("draft");
      const next = await ok("story_readiness", { id });
      await ok("story_trash", { ...request(), id, expectedRevision: next.revision, confirm: "move story to trash" });
      expect((await payload.findByID({ collection: "stories", id, trash: true })).deletedAt).toBeTruthy();
    } finally { await client.close(); await writer.close(); }
  });

  it("manages polls through native lifecycle and keeps aggregate results separately consented and suppressed", async () => {
    const pollScope = [MCP_READ_WRITE, MCP_POLLS_SCOPE].join(" ");
    const resultScope = [MCP_READ_WRITE, MCP_POLL_RESULTS_SCOPE].join(" ");
    const all = [MCP_READ_WRITE, MCP_MANAGE_SCOPE, MCP_POLLS_SCOPE, MCP_POLL_RESULTS_SCOPE].join(" ");
    expect(authorization(oauthParams("test-client", pollScope).query, settings)).toBeNull();
    expect(authorization(oauthParams("test-client", resultScope).query, settings)).toBeNull();
    const pollToken = await issue("admin", "poll-client", pollScope);
    const upgrade = new URLSearchParams({ grant_type: "refresh_token", client_id: "poll-client", refresh_token: pollToken.refresh_token, scope: all });
    expect((await exchangeToken(payload, form("/mcp/token", upgrade), settings)).status).toBe(400);
    const admin = await clientFor(pollToken.access_token);
    const resultToken = await issue("admin", "poll-client", resultScope);
    const analyst = await clientFor(resultToken.access_token);
    const writer = await clientFor((await issue("writer", "poll-client", all)).access_token);
    const manager = await clientFor((await issue("admin", "poll-client", all)).access_token);
    const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await call(client, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    const request = () => ({ requestId: randomUUID() });
    try {
      const names = (await admin.listTools()).tools.map((t) => t.name);
      expect(names).toContain("poll_publish");
      expect(names).not.toContain("poll_results_get");
      expect(names).not.toContain("poll_delete");
      const resultNames = (await analyst.listTools()).tools.map((t) => t.name);
      expect(resultNames).toContain("poll_results_get");
      expect(resultNames).not.toContain("poll_create");
      expect((await handleMcp(payload, rpc(resultToken.access_token), { ...settings, clients: settings.clients.map((c) => ({ ...c, allowPollResults: false })) })).status).toBe(401);
      await expect(call(writer, "poll_create", { ...request(), title: "Forbidden" })).rejects.toThrow("Tool poll_create not found");
      const definition = { format: 1, settings: { title: "MCP survey" }, questions: [
        { kind: "select_one", name: "answer_choice", label: "Pick an option", list: "options", required: true },
        { kind: "text", name: "comment", label: "Comments" }
      ], lists: [{ name: "options", choices: [{ name: "yes", label: "Yes" }, { name: "no", label: "No" }] }] };
      const args = { ...request(), title: "MCP survey", definition };
      const created = await ok(admin, "poll_create", args);
      expect(await ok(admin, "poll_create", args)).toMatchObject({ id: created.id, replayed: true });
      const id = created.id;
      const draft = await ok(admin, "poll_get", { id });
      expect(draft.status).toBe("draft");
      expect(JSON.stringify(draft)).not.toMatch(/accessCodeHash|pairingCode|responsesByMode|"key":/);
      expect((await call(writer, "poll_get", { id })).isError).toBe(true);
      expect((await ok(admin, "poll_draft_validate", { id })).errors).toBe(0);
      const edit = { ...request(), id, expectedUpdatedAt: draft.updatedAt, draftRevision: draft.draftRevision, edit: { type: "question_upsert", value: { kind: "note", name: "intro", label: "Thank you!" }, index: 0 } };
      const edited = await ok(admin, "poll_draft_edit", edit);
      expect(edited.draftRevision).toBe(draft.draftRevision + 1);
      expect((await call(admin, "poll_draft_edit", { ...edit, ...request() })).isError).toBe(true);
      const published = await ok(admin, "poll_publish", { ...request(), id, expectedUpdatedAt: edited.updatedAt, draftRevision: edited.draftRevision, confirm: "publish poll" });
      expect(published).toMatchObject({ status: "open", versionNumber: 1 });
      const versionId = published.currentVersionId;
      expect((await ok(admin, "poll_definition_get", { id, versionId })).items[0].name).toBe("intro");
      const granted = await ok(admin, "poll_settings_update", { ...request(), id, expectedUpdatedAt: published.updatedAt, confirm: "change poll settings", patch: { interviewers: [users.writer.id], publicLink: { enabled: true } } });
      expect((await ok(admin, "poll_public_link_get", { id })).path).toBeTruthy();
      expect((await call(writer, "poll_results_get", { id })).isError).toBe(true);
      const location = await ok(admin, "poll_location_save", { ...request(), name: "MCP library" });
      expect((await ok(writer, "poll_locations_list", {})).locations.some((l: any) => l.id === location.id)).toBe(true);
      const sessionArgs = { ...request(), surveyId: id, locationId: location.id };
      const session = await ok(writer, "poll_session_create", sessionArgs);
      expect(await ok(writer, "poll_session_create", sessionArgs)).toMatchObject({ id: session.id, replayed: true });
      const sessions = await ok(writer, "poll_sessions_list", { id });
      expect(sessions.sessions).toHaveLength(1);
      expect(JSON.stringify(sessions)).not.toMatch(/pairing|kioskToken|ticket/i);
      const ending = { ...request(), sessionId: session.id, confirm: "end poll session" };
      await ok(writer, "poll_session_end", ending);
      expect(await ok(writer, "poll_session_end", ending)).toMatchObject({ ended: true, replayed: true });
      expect((await ok(writer, "poll_sessions_list", { id })).sessions[0].status).toBe("ended");
      await ok(admin, "poll_settings_update", { ...request(), id, expectedUpdatedAt: granted.updatedAt, confirm: "change poll settings", patch: { analysts: [users.writer.id] } });
      const db = await pollDb(payload);
      const insert = async (count: number, choice: string) => db.insert(pollResponses).values(Array.from({ length: count }, () => ({
        submissionId: randomUUID(), surveyId: id, versionId, mode: "public" as const,
        answers: { answer_choice: { status: "answered", value: choice }, comment: { status: "answered", value: "PRIVATE_STUDENT_ANSWER_SENTINEL" } }
      })));
      await insert(1, "yes");
      const small = await ok(analyst, "poll_results_get", { id });
      expect(small.suppressed).toBe(true);
      expect(small).not.toHaveProperty("responses");
      await insert(5, "no");
      const rare = await ok(analyst, "poll_results_get", { id });
      expect(rare.questions.find((q: any) => q.name === "answer_choice").suppressed).toBe(true);
      await insert(4, "yes");
      const safe = await ok(writer, "poll_results_get", { id });
      expect(safe.responses).toBe(10);
      expect(safe.questions.find((q: any) => q.name === "answer_choice").choices.map((c: any) => c.count)).toEqual([5, 5]);
      expect(safe.questions.find((q: any) => q.name === "comment").suppressed).toBe(true);
      expect(JSON.stringify(safe)).not.toContain("PRIVATE_STUDENT_ANSWER_SENTINEL");
      expect(JSON.stringify(await ok(admin, "polls_list", {}))).not.toMatch(/"responses":/);
      const current = await ok(manager, "poll_get", { id });
      const deletion = { ...request(), id, expectedUpdatedAt: current.updatedAt, confirmTitle: current.title, confirm: "delete poll and all responses" };
      await expect(call(writer, "poll_delete", deletion)).rejects.toThrow("Tool poll_delete not found");
      expect(await ok(manager, "poll_delete", deletion)).toMatchObject({ deleted: true });
      expect((await call(analyst, "poll_results_get", { id })).isError).toBe(true);
    } finally { await Promise.all([admin, analyst, writer, manager].map((c) => c.close())); }
  });

  it("imports authorized ChatGPT attachments through native Media and Reporting with safe replay", async () => {
    const reportingScope = MCP_READ_WRITE + " " + MCP_REPORTING_SCOPE;
    const reader = await clientFor((await issue("writer")).access_token);
    const writer = await clientFor((await issue("writer", "test-client", MCP_READ_WRITE)).access_token);
    const reporter = await clientFor((await issue("writer", "advanced-client", reportingScope)).access_token);
    const outsider = await clientFor((await issue("other", "advanced-client", reportingScope)).access_token);
    const participant = await clientFor((await issue("participant", "advanced-client", reportingScope)).access_token);
    const image = await sharp({ create: { width: 32, height: 32, channels: 3, background: "red" } }).png().toBuffer();
    const audio = Buffer.alloc(16044);
    audio.write("RIFF", 0); audio.writeUInt32LE(16036, 4); audio.write("WAVEfmt ", 8);
    audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22);
    audio.writeUInt32LE(8000, 24); audio.writeUInt32LE(16000, 28); audio.writeUInt16LE(2, 32); audio.writeUInt16LE(16, 34);
    audio.write("data", 36); audio.writeUInt32LE(16000, 40);
    const samples: Record<string, Buffer> = {
      image, audio, document: Buffer.from("CONFIDENTIAL_ATTACHMENT_SENTINEL"),
      transcript: Buffer.from("WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nAn off-record interview.\n")
    };
    const fetch = vi.spyOn(fileInput, "downloadMcpFile").mockImplementation(async (file) => ({ data: samples[file.file_id]! }));
    const attachment = (file_id: string, file_name?: string) => ({ file_id, download_url: "https://files.oaiusercontent.com/a?secret=first", ...(file_name ? { file_name } : {}) });
    const call = (client: Client, name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
    const ok = async (client: Client, name: string, args: Record<string, unknown>) => {
      const response = await call(client, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      expect(JSON.stringify(response)).not.toMatch(/secret=first|oaiusercontent|CONFIDENTIAL_ATTACHMENT_SENTINEL/);
      return response.structuredContent as Record<string, any>;
    };
    try {
      expect((await reader.listTools()).tools.map(t => t.name)).not.toContain("media_upload");
      const ordinary = (await writer.listTools()).tools;
      expect(ordinary.find(t => t.name === "media_upload")?._meta?.["openai/fileParams"]).toEqual(["file"]);
      expect(ordinary.map(t => t.name)).not.toContain("reporting_file_upload");
      const tools = (await reporter.listTools()).tools;
      for (const name of ["media_upload", "reporting_file_upload", "reporting_transcript_import"]) {
        const tool = tools.find(t => t.name === name)!;
        expect(tool._meta?.["openai/fileParams"]).toEqual(["file"]);
        expect(tool.inputSchema.properties).toHaveProperty("file");
      }
      const mediaArgs = { requestId: randomUUID(), file: attachment("image") };
      const uploaded = await ok(writer, "media_upload", mediaArgs);
      expect(await payload.findByID({ collection: "media", id: uploaded.mediaId, depth: 0 })).toMatchObject({ mimeType: "image/png", uploadedBy: users.writer.id });
      expect(await ok(writer, "media_upload", { ...mediaArgs, file: { ...mediaArgs.file, download_url: "https://files.oaiusercontent.com/a?secret=renewed" } })).toMatchObject({ mediaId: uploaded.mediaId, replayed: true });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect((await call(writer, "media_upload", { ...mediaArgs, file: attachment("document", "note.txt") })).isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);

      const source = await payload.create({ collection: "sources", data: { story: storyId, label: "File source", groundRules: "off-record", status: "planned" }, user: users.writer, overrideAccess: false });
      const documentArgs = { requestId: randomUUID(), storyId, sourceId: source.id, confidential: true, file: attachment("document", "notes.txt") };
      expect((await call(outsider, "reporting_file_upload", documentArgs)).isError).toBe(true);
      expect(fetch).toHaveBeenCalledTimes(1);
      await ok(writer, "media_update", { requestId: randomUUID(), id: uploaded.mediaId, expectedUpdatedAt: uploaded.updatedAt, patch: { alt: "Searchmedia red square", credit: "Creditsentinel" } });
      expect((await ok(writer, "media_list", { search: "Creditsentinel Searchmedia" })).media.map((row: any) => row.id)).toEqual([uploaded.mediaId]);
      expect((await reader.listTools()).tools.map(t => t.name)).not.toContain("media_list");
      const saved = await ok(reporter, "reporting_file_upload", documentArgs);
      expect(await payload.findByID({ collection: "reporting-files", id: saved.id, depth: 0 })).toMatchObject({ kind: "document", createdBy: users.writer.id, confidential: true, groundRules: { rule: "off-record", sourceId: source.id } });
      expect(JSON.stringify(await ok(participant, "reporting_files_list", { storyId }))).not.toContain("notes.txt");
      const recording = await ok(reporter, "reporting_file_upload", { ...documentArgs, requestId: randomUUID(), file: attachment("audio", "interview.wav") });
      const standalone = await ok(reporter, "reporting_transcript_import", { ...documentArgs, requestId: randomUUID(), file: attachment("transcript", "interview.vtt") });
      expect(standalone.segments).toBe(1);
      const linkedArgs = { requestId: randomUUID(), storyId, recordingId: recording.id, file: attachment("transcript", "interview.vtt") };
      const linked = await ok(reporter, "reporting_transcript_import", linkedArgs);
      expect(linked).toMatchObject({ fileId: recording.id, segments: 1 });
      expect(await payload.findByID({ collection: "reporting-transcripts", id: linked.transcriptId, depth: 0 })).toMatchObject({ origin: "manual", confidential: true, groundRules: { rule: "off-record", sourceId: source.id } });
      expect(await ok(reporter, "reporting_transcript_import", linkedArgs)).toMatchObject({ transcriptId: linked.transcriptId, replayed: true });
      expect(fetch).toHaveBeenCalledTimes(5);
      expect((await call(reporter, "reporting_transcript_import", { ...linkedArgs, requestId: randomUUID() })).isError).toBe(true);
      expect((await call(participant, "reporting_transcript_get", { id: linked.transcriptId })).isError).toBe(true);
    } finally {
      fetch.mockRestore();
      await Promise.all([reader, writer, reporter, outsider, participant].map(c => c.close()));
    }
  });

  it("ranks and filters cross-resource planning search without revealing unauthorized matches", async () => {
    const admin = { user: users.admin, overrideAccess: false as const };
    const writer = { user: users.writer, overrideAccess: false as const };
    const startAt = "2027-01-12T15:00:00.000Z";
    const exact = await payload.create({ collection: "stories", draft: true, data: { headline: "Searchalpha Searchbeta", contributors: [users.writer.linkedPerson as number] }, ...writer });
    const project = await payload.create({ collection: "collections", data: { name: "Searchalpha Searchbeta coverage", type: "project", status: "planning", brief: "SEARCH_PRIVATE_BRIEF" }, ...admin });
    const task = await payload.create({ collection: "tasks", data: { title: "Searchbeta Searchalpha task", story: exact.id, assignees: [users.writer.id] }, ...admin });
    const appointment = await payload.create({ collection: "appointments", data: { story: exact.id, title: "Searchalpha Searchbeta interview", scheduleMode: "exact", kind: "interview", status: "planned", startAt, notes: "SEARCH_PRIVATE_APPOINTMENT", location: "SEARCH_PRIVATE_LOCATION" }, ...admin });
    const production = await payload.create({ collection: "production-assignments", data: { story: exact.id, title: "Searchalpha Searchbeta photos", type: "photo", status: "needed", notes: "SEARCH_PRIVATE_PRODUCTION" }, ...admin });
    const meeting = await payload.create({ collection: "meetings", data: { title: "Searchalpha Searchbeta meeting", startAt, status: "scheduled", notes: "SEARCH_PRIVATE_MEETING" }, ...admin });
    const event = await payload.create({ collection: "events", data: { title: "Searchalpha Searchbeta event", slug: "searchalpha-searchbeta-event", startAt, eventStatus: "scheduled", _status: "published" }, ...admin });
    const linked = await payload.create({ collection: "event-plans", data: { event: event.id, decision: "cover", notes: "SEARCH_PRIVATE_LINKED" }, ...admin });
    const privatePlan = await payload.create({ collection: "event-plans", data: { title: "Searchalpha Searchbeta private event", startAt, decision: "cover", notes: "SEARCH_PRIVATE_PLAN" }, ...admin });
    const unpublished = await payload.create({ collection: "events", draft: true, data: { title: "Searchalpha Searchbeta secret event", slug: "searchalpha-secret-event", startAt }, ...admin });
    const section = await payload.create({ collection: "sections", data: { name: "Search testing", slug: "search-testing" } });
    const publicStory = await payload.create({ collection: "stories", data: { headline: "Search public version", section: section.id, body: plainTextToLexical("SEARCH_PRIVATE_ARTICLE_BODY") as never, contributors: [users.writer.linkedPerson as number], _status: "published" } as never, ...admin });
    const assigned = await payload.create({ collection: "tasks", data: { title: "Review published story", story: publicStory.id, assignees: [users.participant.id] }, ...admin });
    await payload.update({ collection: "stories", id: publicStory.id, draft: true, data: { headline: "SEARCH_PRIVATE_REWRITE" }, ...writer });
    const reader = await clientFor((await issue("writer")).access_token);
    const outsider = await clientFor((await issue("other")).access_token);
    const participant = await clientFor((await issue("participant")).access_token);
    const call = (c: Client, name: string, args: Record<string, unknown>) => c.callTool({ name, arguments: args });
    const ok = async (c: Client, name: string, args: Record<string, unknown>) => {
      const response = await call(c, name, args);
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      return response.structuredContent as Record<string, any>;
    };
    const query = "Searchalpha Searchbeta";
    const expected = [`story:${exact.id}`, `collection:${project.id}`, `task:${task.id}`, `appointment:${appointment.id}`, `production:${production.id}`, `meeting:${meeting.id}`, `event:${event.id}`, `plan:${privatePlan.id}`];
    try {
      const catalog = (await reader.listTools()).tools;
      expect(Object.keys(catalog.find(t => t.name === "search")!.inputSchema.properties!)).toEqual(["query"]);
      expect(Object.keys(catalog.find(t => t.name === "fetch")!.inputSchema.properties!)).toEqual(["id"]);
      const result = await ok(reader, "search", { query });
      expect(result.results[0].id).toBe(expected[0]);
      expect(result.results.map((row: any) => row.id).sort()).toEqual([...expected].sort());
      expect(Object.keys(result)).toEqual(["results"]);
      for (const row of result.results) {
        expect(Object.keys(row).sort()).toEqual(["id", "title", "url"]);
        const fetched = await ok(reader, "fetch", { id: row.id });
        expect(fetched).toMatchObject({ id: row.id, title: row.title, url: row.url, metadata: { planningOnly: true } });
        expect(JSON.stringify(fetched)).not.toContain("SEARCH_PRIVATE_");
      }
      expect((await ok(reader, "fetch", { id: `event:${event.id}` })).text).toContain("Coverage: cover");
      expect((await call(reader, "fetch", { id: `plan:${linked.id}` })).isError).toBe(true);
      expect((await call(reader, "fetch", { id: `event:${unpublished.id}` })).isError).toBe(true);
      const filtered = await ok(reader, "newsroom_search", { query: "find me Searchbeta Searchalpha", kinds: ["meeting", "task"], limit: 1 });
      expect(filtered.results).toHaveLength(1);
      expect(filtered.nextOffset).toBe(1);
      const next = await ok(reader, "newsroom_search", { query: "find me Searchbeta Searchalpha", kinds: ["meeting", "task"], limit: 1, offset: 1 });
      expect(next.results[0].id).not.toBe(filtered.results[0].id);
      expect(next.nextOffset).toBeNull();
      expect(next.incomplete).toBe(false);
      expect((await ok(reader, "newsroom_search", { query, updatedAfter: "2099-01-01T00:00:00Z" })).results).toEqual([]);
      for (const token of ["SEARCH_PRIVATE_BRIEF", "SEARCH_PRIVATE_APPOINTMENT", "SEARCH_PRIVATE_LOCATION", "SEARCH_PRIVATE_MEETING", "SEARCH_PRIVATE_PLAN", "SEARCH_PRIVATE_PRODUCTION", "SEARCH_PRIVATE_ARTICLE_BODY", "CONFIDENTIAL_SOURCE_SENTINEL"]) {
        expect((await ok(reader, "search", { query: token })).results).toEqual([]);
      }
      const outside = await ok(outsider, "search", { query });
      for (const id of [`story:${exact.id}`, `task:${task.id}`, `appointment:${appointment.id}`, `production:${production.id}`]) {
        expect(outside.results.map((row: any) => row.id)).not.toContain(id);
        expect((await call(outsider, "fetch", { id })).isError).toBe(true);
      }
      expect((await ok(reader, "search", { query: "SEARCH_PRIVATE_REWRITE" })).results).toMatchObject([{ id: `story:${publicStory.id}` }]);
      expect((await ok(participant, "search", { query: "MCP private planning story" })).results).toMatchObject([{ id: `story:${storyId}` }]);
      expect((await ok(participant, "search", { query: "SEARCH_PRIVATE_REWRITE" })).results).toEqual([]);
      expect((await ok(participant, "search", { query: "Search public version" })).results).toMatchObject([{ id: `story:${publicStory.id}` }]);
      expect((await ok(participant, "fetch", { id: `story:${publicStory.id}` })).title).toBe("Search public version");
      expect((await ok(outsider, "stories_search", { query: "Search public version" })).stories).toMatchObject([{ id: publicStory.id }]);
      await payload.update({ collection: "tasks", id: assigned.id, data: { assignees: [users.writer.id] }, ...admin });
      expect((await call(participant, "fetch", { id: `story:${publicStory.id}` })).isError).toBe(true);
    } finally {
      await Promise.all([reader, outsider, participant].map(c => c.close()));
    }
  });

  it("denies a disabled account even when its OAuth connection has not expired", async () => {
    const token = await issue("other");
    await payload.update({ collection: "users", id: users.other.id, data: { enabled: false } });
    expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(401);
  });
});


describe("MCP event subscriptions and transactional outbox", () => {
  it("verifies, refreshes, filters, rolls back, retries and revokes without sending private content", async () => {
    vi.stubEnv("BYLINE_MCP_ENABLED", "1");
    vi.stubEnv("BYLINE_MCP_CLIENTS", JSON.stringify(settings.clients));
    vi.stubEnv("BYLINE_INTEGRATIONS_SECRET", "events-test-key-".repeat(4));
    const db = mcpDb(payload);
    const token = await issue("writer", "event-client", "byline:read byline:write byline:events");
    const [grant] = await db.select().from(mcpGrants).where(eq(mcpGrants.accessHash, digest(token.access_token)));
    expect(grant?.eventsEnabled).toBe(true);
    const req = await createLocalReq({ user: users.writer }, payload);
    const ctx = screenContext(req, "America/New_York");
    const challenge = vi.fn(async (_url: string, _headers: Record<string, string>, body: string) => ({
      status: 200, body: JSON.stringify({ challenge: JSON.parse(body).challenge })
    }));
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "byline-test", version: "1" }, { capabilities: { events: {} } as ServerCapabilities });
      registerEventHandlers(server, ctx, { write: false, eventsEnabled: true, grantId: grant!.id, accessHash: digest(token.access_token) }, challenge);
      return server;
    }, { responseMode: "json" });
    const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
    const url = "https://receiver.example.test/callback";
    const secret = "whsec_" + Buffer.alloc(32, 9).toString("base64");
    const params = { name: "review-submitted", arguments: { storyId }, delivery: { mode: "webhook", url, secret }, cursor: null };
    const resultSchema = z.object({ id: z.string(), refreshBefore: z.string(), cursor: z.null(), truncated: z.boolean() });
    try {
      const first = await client.request({ method: "events/subscribe", params }, resultSchema);
      expect(await client.request({ method: "events/subscribe", params }, resultSchema)).toMatchObject({ id: first.id });
      expect(challenge).toHaveBeenCalledTimes(1);
      const [stored] = await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id));
      expect(JSON.stringify(stored)).not.toContain(secret);
      expect(JSON.stringify(stored)).not.toContain(url);

      // Both rotations verify against the same initial destination; the second
      // commit must keep the first committed replacement as its previous key.
      const rotations = [10, 11].map((byte) => "whsec_" + Buffer.alloc(32, byte).toString("base64"));
      const gates = rotations.map(() => {
        let entered!: () => void, release!: () => void;
        const ready = new Promise<void>((resolve) => { entered = resolve; });
        const wait = new Promise<void>((resolve) => { release = resolve; });
        challenge.mockImplementationOnce(async (_url, _headers, body) => {
          entered();
          await wait;
          return { status: 200, body: JSON.stringify({ challenge: JSON.parse(body).challenge }) };
        });
        return { ready, release };
      });
      const rotated = (key: string) => ({ ...params, delivery: { ...params.delivery, secret: key } });
      const firstRotation = client.request({ method: "events/subscribe", params: rotated(rotations[0]!) }, resultSchema);
      await gates[0]!.ready;
      const secondRotation = client.request({ method: "events/subscribe", params: rotated(rotations[1]!) }, resultSchema);
      await gates[1]!.ready;
      gates[0]!.release();
      await firstRotation;
      gates[1]!.release();
      await secondRotation;
      const [latest] = await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id));
      expect(JSON.parse(decryptSecret(latest!.destination, process.env.BYLINE_INTEGRATIONS_SECRET!))).toMatchObject({
        secret: rotations[1], previous: { secret: rotations[0] }
      });

      const fresh = () => createLocalReq({ user: users.writer }, payload);
      const rollbackReq = await fresh();
      await expect(inTransaction(rollbackReq, async () => {
        await recordStoryActivity(rollbackReq, storyId, "review-submitted");
        throw new Error("rollback");
      })).rejects.toThrow("rollback");
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(0);

      const ownReq = await fresh();
      actThroughApplication(ownReq, { id: "event-client", name: "Event client", icon: "generic" });
      await recordStoryActivity(ownReq, storyId, "review-submitted");
      await recordStoryActivity(await fresh(), storyId, "review-approved");
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(0);

      await recordStoryActivity(await fresh(), storyId, "review-submitted");
      const [pending] = await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id));
      expect(pending).toBeTruthy();
      const send = vi.fn(async (_url: string, _headers: Record<string, string>, body: string) => {
        expect(JSON.parse(body)).toMatchObject({ eventId: pending!.id, name: params.name, data: { storyId }, cursor: null });
        expect(Object.keys(JSON.parse(body).data)).toEqual(["storyId"]);
        return { status: 503, body: "" };
      });
      await deliverDueEvents(payload, settings, send);
      expect(send).toHaveBeenCalledTimes(1);
      await db.update(mcpEventDeliveries).set({ nextAt: new Date(0) }).where(eq(mcpEventDeliveries.id, pending!.id));
      send.mockResolvedValueOnce({ status: 200, body: "" });
      await deliverDueEvents(payload, settings, send);
      expect(send).toHaveBeenCalledTimes(2);
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(0);

      // Removing a previously approved scope invalidates the entire event grant.
      await recordStoryActivity(await fresh(), storyId, "review-submitted");
      const restricted = { ...settings, clients: settings.clients.map((entry) => entry.id === "event-client" ? { ...entry, allowWrite: false } : entry) };
      await deliverDueEvents(payload, restricted, send);
      expect(send).toHaveBeenCalledTimes(2);
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(0);

      // An old 410 cannot accidentally erase a subscription refreshed during delivery.
      await recordStoryActivity(await fresh(), storyId, "review-submitted");
      const authorization: (boolean | undefined)[] = [];
      const stale: WebhookSender = async (_url, _headers, _body, options) => {
        authorization.push(await options?.beforeSend?.());
        await client.request({ method: "events/subscribe", params: rotated(rotations[1]!) }, resultSchema);
        authorization.push(await options?.beforeSend?.());
        return { status: 410, body: "" };
      };
      await deliverDueEvents(payload, settings, stale);
      expect(authorization).toEqual([true, false]);
      expect(await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id))).toHaveLength(1);
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(1);
      await db.update(mcpEventDeliveries).set({ nextAt: new Date(0) }).where(eq(mcpEventDeliveries.subscriptionId, first.id));
      await deliverDueEvents(payload, settings, async () => ({ status: 410, body: "" }));
      expect(await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id))).toHaveLength(0);

      await client.request({ method: "events/unsubscribe", params: { name: params.name, arguments: params.arguments, delivery: { mode: "webhook", url } } }, z.object({}));
      expect(await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id))).toHaveLength(0);
      await client.request({ method: "events/subscribe", params }, resultSchema);
      await recordStoryActivity(await fresh(), storyId, "review-submitted");
      await revokeConnection(payload, users.writer.id, grant!.id);
      expect(await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, first.id))).toHaveLength(0);
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, first.id))).toHaveLength(0);
    } finally {
      await client.close();
      vi.unstubAllEnvs();
    }
  });
});

describe("native coordination events", () => {
  it("observes native mutations, filters assignments to the recipient and rechecks access before sending", async () => {
    vi.stubEnv("BYLINE_MCP_ENABLED", "1");
    vi.stubEnv("BYLINE_MCP_CLIENTS", JSON.stringify(settings.clients));
    vi.stubEnv("BYLINE_INTEGRATIONS_SECRET", "events-test-key-".repeat(4));
    const db = mcpDb(payload);
    const token = await issue("writer", "event-client", "byline:read byline:events");
    const [grant] = await db.select().from(mcpGrants).where(eq(mcpGrants.accessHash, digest(token.access_token)));
    const ctx = screenContext(await createLocalReq({ user: users.writer }, payload), "America/New_York");
    const challenge = vi.fn(async (_url: string, _headers: Record<string, string>, body: string) => ({
      status: 200, body: JSON.stringify({ challenge: JSON.parse(body).challenge })
    }));
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "byline-test", version: "1" }, { capabilities: { events: {} } as ServerCapabilities });
      registerEventHandlers(server, ctx, { write: false, eventsEnabled: true, grantId: grant!.id, accessHash: digest(token.access_token) }, challenge);
      return server;
    }, { responseMode: "json" });
    const client = new Client({ name: "test", version: "1" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
    await client.connect(new StreamableHTTPClientTransport(new URL(settings.resource), { fetch: (url, init) => handler.fetch(new Request(url, init)) }));
    const delivery = { mode: "webhook", url: "https://receiver.example.test/coordination", secret: "whsec_" + Buffer.alloc(32, 11).toString("base64") };
    const subscribe = (name: string, args: Record<string, unknown> = {}) => client.request(
      { method: "events/subscribe", params: { name, arguments: args, delivery, cursor: null } }, z.object({ id: z.string() }));
    const admin = { user: users.admin, overrideAccess: false as const };
    const received: { name: string; data: Record<string, number> }[] = [];
    const send = vi.fn<WebhookSender>(async (_url, _headers, body, options) => {
      if (!await options?.beforeSend?.()) throw new Error("Event no longer authorized");
      const event = JSON.parse(body);
      received.push({ name: event.name, data: event.data });
      return { status: 200, body: "" };
    });

    try {
      await subscribe("task-assigned", { assignedToMe: true });
      await subscribe("meeting-created");
      await subscribe("coverage-plan-created");
      await subscribe("coverage-event-changed");
      await subscribe("project-created");
      expect(challenge).toHaveBeenCalledTimes(1);

      const assigned = await payload.create({ collection: "tasks", data: { title: "ASSIGNMENT_PRIVATE", assignees: [users.writer.id] }, ...admin });
      const unrelated = await payload.create({ collection: "tasks", data: { title: "OTHER_PRIVATE", assignees: [users.participant.id] }, ...admin });
      await expect(subscribe("task-created", { taskId: unrelated.id })).rejects.toThrow("This connection cannot subscribe");
      const reassigned = await payload.create({ collection: "tasks", data: { title: "REASSIGNED_PRIVATE", assignees: [users.writer.id] }, ...admin });
      await payload.update({ collection: "tasks", id: reassigned.id, data: { assignees: [users.participant.id] }, ...admin });
      // Adding another assignee does not send a second 'assigned to me' event.
      await payload.update({ collection: "tasks", id: assigned.id, data: { assignees: [users.writer.id, users.participant.id] }, ...admin });
      const startAt = "2027-01-12T15:00:00.000Z";
      const meeting = await payload.create({ collection: "meetings", data: { title: "MEETING_PRIVATE", startAt, status: "scheduled", notes: "PRIVATE_MEETING_NOTES" }, ...admin });
      const plan = await payload.create({ collection: "event-plans", data: { title: "PLAN_PRIVATE", startAt, decision: "cover", notes: "PRIVATE_PLANNING_NOTES" }, ...admin });
      const project = await payload.create({ collection: "collections", data: { name: "PROJECT_PRIVATE", type: "project", status: "planning" }, ...admin });
      const event = await payload.create({ collection: "events", data: { title: "Public school event", slug: "mcp-linked-event", startAt, eventStatus: "scheduled", _status: "published" }, ...admin });
      const linked = await payload.create({ collection: "event-plans", data: { event: event.id, decision: "cover" }, ...admin });
      const newStart = "2027-01-12T18:00:00.000Z";
      await payload.update({ collection: "events", id: event.id, draft: true, data: { startAt: newStart }, ...admin });
      await deliverDueEvents(payload, settings, send);
      expect(received).toEqual(expect.arrayContaining([
        { name: "task-assigned", data: { taskId: assigned.id } },
        { name: "meeting-created", data: { meetingId: meeting.id } },
        { name: "coverage-plan-created", data: { planId: plan.id } },
        { name: "coverage-plan-created", data: { planId: linked.id } },
        { name: "project-created", data: { projectId: project.id } }
      ]));
      expect(received).toHaveLength(5);
      await payload.update({ collection: "events", id: event.id, data: { startAt: newStart, _status: "published" }, ...admin });
      await deliverDueEvents(payload, settings, send);
      expect(received).toHaveLength(6);
      expect(received[5]).toEqual({ name: "coverage-event-changed", data: { planId: linked.id } });
      expect(JSON.stringify(received)).not.toContain("PRIVATE");
    } finally {
      await revokeConnection(payload, users.writer.id, grant!.id);
      await client.close();
      vi.unstubAllEnvs();
    }
  });
});

describe("MCP event resource migration", () => {
  it("preserves story subscriptions and pending deliveries across upgrade and safe rollback", async () => {
    const { up, down } = await import("../../src/migrations/20261208_032314_mcp_event_resources");
    const token = await issue("writer", "event-client", "byline:read byline:events");
    const db = mcpDb(payload);
    const [grant] = await db.select().from(mcpGrants).where(eq(mcpGrants.accessHash, digest(token.access_token)));
    const expiresAt = new Date(Date.now() + 3600_000);
    const storySub = "migration-story-sub";
    const taskSub = "migration-task-sub";
    await db.insert(mcpEventSubscriptions).values([
      { id: storySub, grantId: grant!.id, name: "story-created", resourceId: 42, destination: {}, expiresAt },
      { id: taskSub, grantId: grant!.id, name: "task-assigned", resourceId: 43, assignedToMe: true, destination: {}, expiresAt }
    ]);
    await db.insert(mcpEventDeliveries).values([
      { id: "migration-story-event", subscriptionId: storySub, resourceId: 42, occurredAt: new Date(), nextAt: new Date() },
      { id: "migration-task-event", subscriptionId: taskSub, resourceId: 43, occurredAt: new Date(), nextAt: new Date() }
    ]);
    const req = await createLocalReq({ user: users.admin }, payload);
    // Run the real generated migration, not a schema push. On downgrade,
    // later subscriptions and their deliveries must be removed before rename.
    await down({ db, payload, req });
    await up({ db, payload, req });
    try {
      const rows = await db.select().from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.grantId, grant!.id));
      expect(rows).toMatchObject([{ id: storySub, resourceId: 42, assignedToMe: false }]);
      const deliveries = await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, storySub));
      expect(deliveries).toMatchObject([{ id: "migration-story-event", resourceId: 42 }]);
      expect(await db.select().from(mcpEventDeliveries).where(eq(mcpEventDeliveries.subscriptionId, taskSub))).toHaveLength(0);
    } finally {
      await revokeConnection(payload, users.writer.id, grant!.id);
    }
  });
});
