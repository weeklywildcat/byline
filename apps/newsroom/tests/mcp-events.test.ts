import { createHmac } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer, type ServerCapabilities } from "@modelcontextprotocol/server";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { clientScopes, mcpConfig, normalizedScopes } from "../src/mcp/config";
import { eventCatalog, eventData, parseEventArguments } from "../src/mcp/events-catalog";
import { nativeEventNames } from "../src/mcp/event-producers";
import { registerEventHandlers } from "../src/mcp/events";
import { callbackUrl, publicAddress, signedHeaders, signingKey, verifyCallback } from "../src/mcp/webhooks";

const secret = "whsec_" + Buffer.alloc(32, 7).toString("base64");
const delivery = { mode: "webhook", url: "https://receiver.example.test/callback", secret };
const access = { write: false, eventsEnabled: true, grantId: "", accessHash: "" };

describe("MCP events", () => {
  it("requires a separate opt-in, independent of writes, and a dedicated encryption key", () => {
    const env = { BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_MCP_CHATGPT: '{"allowEvents":true}' };
    expect(clientScopes(mcpConfig(env)!.clients[0]!)).toEqual(["byline:read"]);
    expect(clientScopes(mcpConfig({ ...env, BYLINE_INTEGRATIONS_SECRET: "s".repeat(32) })!.clients[0]!)).toEqual(["byline:read", "byline:events"]);
    expect(normalizedScopes("byline:events")).toBeNull();
    expect(normalizedScopes("byline:events byline:read")).toBe("byline:read byline:events");
  });

  for (const modern of [false, true]) it(`discovers event schemas and requires authentication for subscriptions (${modern ? "modern" : "legacy"})`, async () => {
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "byline-test", version: "1" }, { capabilities: { events: {} } as ServerCapabilities });
      registerEventHandlers(server, null, access);
      return server;
    }, { responseMode: "json", maxSubscriptions: 0 });
    let discovery = "";
    const transport = new StreamableHTTPClientTransport(new URL("https://desk.example.test/mcp"), {
      fetch: async (url, init) => {
        const result = await handler.fetch(new Request(url, init));
        if (String(init?.body).includes(modern ? "server/discover" : "initialize")) {
          const request = JSON.parse(String(init?.body));
          if (request.method === (modern ? "server/discover" : "initialize")) discovery = await result.clone().text();
        }
        return result;
      },
    });
    const client = new Client({ name: "test", version: "1" }, modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {});
    await client.connect(transport);
    try {
      // The generic SDK client strips unknown capabilities; assert the wire response.
      expect(discovery).toContain('"events":{}');
      const result = await client.request({ method: "events/list", params: {} }, z.object({ events: z.array(z.unknown()) }));
      expect(result.events).toEqual(eventCatalog);
      expect(result.events.length).toBeGreaterThan(30);
      await expect(client.request({ method: "events/subscribe", params: { name: "story-created", arguments: {}, delivery, cursor: null } }, z.object({}))).rejects.toThrow("This connection cannot subscribe");
    } finally { await client.close(); }
  });

  it("rejects unsafe addresses and callback URL forms", () => {
    for (const ip of ["127.0.0.1", "10.0.0.1", "100.64.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.1", "192.0.2.1", "198.18.0.1", "224.0.0.1", "::1", "::ffff:127.0.0.1", "fc00::1", "fe80::1", "2001:db8::1", "2002:7f00:1::1"])
      expect(publicAddress(ip), ip).toBe(false);
    expect(publicAddress("8.8.8.8")).toBe(true);
    expect(publicAddress("2606:4700:4700::1111")).toBe(true);
    for (const url of ["http://example.com", "https://127.0.0.1", "https://[::1]", "https://example.com:8443", "https://user:pass@example.com", "https://example.com/#fragment", "https://localhost"]) expect(() => callbackUrl(url)).toThrow();
    expect(callbackUrl("https://example.com/callback").href).toBe("https://example.com/callback");
  });

  it("signs the actual body and supports short dual-key rotation", () => {
    const old = "whsec_" + Buffer.alloc(32, 8).toString("base64");
    const body = JSON.stringify({ eventId: "event", data: { storyId: 1 } });
    const headers = signedHeaders("event", "sub", body, [secret, old], new Date(1000));
    expect(headers).toMatchObject({ "webhook-id": "event", "webhook-timestamp": "1", "X-MCP-Subscription-Id": "sub" });
    expect(headers["webhook-signature"]).toBe([secret, old].map((key) => "v1," + createHmac("sha256", signingKey(key)).update("event.1." + body).digest("base64")).join(" "));
    expect(() => signingKey("whsec_abc")).toThrow();
    expect(() => signingKey(secret + "!")).toThrow();
  });

  it("requires a successful signed challenge echo", async () => {
    const send = vi.fn(async (_url: string, headers: Record<string, string>, body: string) => {
      expect(headers["X-MCP-Subscription-Id"]).toBe("sub");
      expect(headers["webhook-signature"]).toContain("v1,");
      expect(JSON.parse(body).type).toBe("verification");
      return { status: 200, body: JSON.stringify({ challenge: JSON.parse(body).challenge }) };
    });
    expect(await verifyCallback(delivery.url, secret, "sub", send)).toBe(true);
    expect(await verifyCallback(delivery.url, secret, "sub", async () => ({ status: 200, body: '{"challenge":"wrong"}' }))).toBe(false);
    expect(await verifyCallback(delivery.url, secret, "sub", async (_url, _headers, body) => ({ status: 302, body }))).toBe(false);
  });
});


describe("native newsroom event catalog", () => {
  it("uses resource-specific IDs and rejects filters from another domain", () => {
    expect(parseEventArguments("story-created", { storyId: 7 })).toEqual({ resourceId: 7, assignedToMe: false });
    expect(parseEventArguments("task-assigned", { taskId: 4, assignedToMe: true })).toEqual({ resourceId: 4, assignedToMe: true });
    expect(parseEventArguments("task-assigned", { assignedToMe: false })).toEqual({ resourceId: null, assignedToMe: false });
    expect(parseEventArguments("task-assigned", { storyId: 7 })).toBeNull();
    expect(parseEventArguments("meeting-created", { assignedToMe: true })).toBeNull();
    expect(parseEventArguments("coverage-decision-changed", { planId: -1 })).toBeNull();
    expect(parseEventArguments("project-created", { projectId: "7" })).toBeNull();
    for (const [event, key] of [["task-assigned", "taskId"], ["meeting-held", "meetingId"], ["coverage-decision-changed", "planId"], ["milestone-reached", "projectId"]] as const) {
      expect(eventData(event, 7)).toEqual({ [key]: 7 });
      expect(eventCatalog.find((definition) => definition.name === event)?.payloadSchema.required).toEqual([key]);
    }
  });

  it("emits meaningful task and assignment transitions without no-op or order-change noise", () => {
    const task = { assignees: [5, 3], state: "open", blockedReason: null };
    expect(nativeEventNames("task", task, null)).toEqual(["task-created", "task-assigned"]);
    expect(nativeEventNames("task", { ...task, assignees: [{ id: 3 }, 5] }, task)).toEqual([]);
    expect(nativeEventNames("task", { ...task, state: "completed", blockedReason: "Needs answer" }, task)).toEqual(["task-completed", "task-blocked"]);
    expect(nativeEventNames("task", { ...task, assignees: [7] }, task)).toEqual(["task-assigned"]);
    expect(nativeEventNames("task", { ...task, assignees: [] }, task)).toEqual([]);
    expect(nativeEventNames("task", task, { ...task, state: "completed", blockedReason: "Waiting" })).toEqual(["task-reopened", "task-unblocked"]);
    expect(nativeEventNames("appointment", { assignees: [1], status: "planned" }, null)).toEqual(["appointment-added", "appointment-assigned"]);
    expect(nativeEventNames("production", { assignees: [1], status: "ready" }, { assignees: [1], status: "planned" })).toEqual(["production-changed"]);
  });

  it("detects meeting, project and planning changes, not unrelated note edits", () => {
    const meeting = { startAt: "2026-12-08T18:00:00Z", status: "scheduled", decisions: [] };
    expect(nativeEventNames("meeting", meeting, null)).toEqual(["meeting-created"]);
    expect(nativeEventNames("meeting", { ...meeting, status: "held", decisions: [{ id: "a" }] }, meeting)).toEqual(["meeting-held", "meeting-decision-recorded"]);
    expect(nativeEventNames("meeting", { ...meeting, notes: "private" }, meeting)).toEqual([]);
    const plan = { decision: "undecided", lead: 1, startAt: "2026-12-08T18:00:00Z" };
    expect(nativeEventNames("plan", { ...plan, decision: "cover", lead: { id: 2 }, startAt: "2026-12-09T18:00:00Z" }, plan))
      .toEqual(["coverage-decision-changed", "coverage-lead-changed", "coverage-plan-rescheduled"]);
    expect(nativeEventNames("plan", { ...plan, lead: { id: 1 }, notes: "private" }, plan)).toEqual([]);
    expect(nativeEventNames("project", { status: "active", lead: 5, members: [1] }, { status: "planned", lead: 2, members: [1] })).toEqual(["project-status-changed", "project-team-changed"]);
    expect(nativeEventNames("project", { status: "active" }, null)).toEqual([]);
  });
});
