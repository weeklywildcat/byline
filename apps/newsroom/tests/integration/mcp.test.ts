import { createHash, randomBytes } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authorization, consentTicket, mcpConfig } from "../../src/mcp/config";
import { authorizationMetadata, beginAuthorization, disconnect, exchangeToken, finishAuthorization, handleMcp, resourceMetadata } from "../../src/mcp/http";
import { connectedApps } from "../../src/mcp/oauth";
import { mcpDb, mcpGrants } from "../../src/mcp/db";
import type { User } from "../../src/payload-types";

const settings = mcpConfig({ BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_MCP_CLIENTS: JSON.stringify([
  { id: "test-client", name: "Test client", redirectUris: ["https://client.example.test/callback"] },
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

function oauthParams(clientId = "test-client") {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: "https://client.example.test/callback", response_type: "code", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "client-state", resource: settings.resource, scope: "byline:read" });
  return { verifier, query };
}
const form = (path: string, params: URLSearchParams, cookie?: string, origin = settings.origin) => new Request(settings.origin + path, { method: "POST", body: params, headers: { origin, ...(cookie ? { cookie } : {}) } });
function approveParams(key: string, query: URLSearchParams) {
  const auth = authorization(query, settings)!;
  return new URLSearchParams({ ...auth, ticket: consentTicket(auth, users[key].id, payload.secret), decision: "approve" });
}
async function codeFor(key: string, clientId = "test-client") {
  const { verifier, query } = oauthParams(clientId);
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
async function issue(key: string, clientId = "test-client") {
  const code = await codeFor(key, clientId);
  const params = tokenParams(code);
  if (clientId === "secret-client") params.set("client_secret", "s".repeat(40));
  const response = await exchangeToken(payload, form("/mcp/token", params), settings);
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body).toMatchObject({ token_type: "Bearer", scope: "byline:read" });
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
        expect(catalog.tools.map((row) => row.name).sort()).toEqual(["byline_identity", "newsroom_today", "staff_list", "stories_search", "story_get"]);
        expect(catalog.tools.every((row) => row.annotations?.readOnlyHint === true)).toBe(true);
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

  it("denies a disabled account even when its OAuth connection has not expired", async () => {
    const token = await issue("other");
    await payload.update({ collection: "users", id: users.other.id, data: { enabled: false } });
    expect((await handleMcp(payload, rpc(token.access_token), settings)).status).toBe(401);
  });
});
