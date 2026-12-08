import { createHmac } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createMcpHandler, McpServer, type ServerCapabilities } from "@modelcontextprotocol/server";
import { z } from "zod";
import { describe, expect, it, vi } from "vitest";
import { clientScopes, mcpConfig, normalizedScopes } from "../src/mcp/config";
import { eventCatalog, storyEvents } from "../src/mcp/events-catalog";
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
      expect(result.events).toHaveLength(Object.keys(storyEvents).length);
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
