import { describe, expect, it } from "vitest";
import { authorization, consentTicket, MCP_READ_WRITE, mcpConfig, validConsent } from "../src/mcp/config";

const env = { BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_MCP_CLIENTS: JSON.stringify([{ id: "client", name: "Test", redirectUris: ["https://client.example.test/callback"] }]) };
const params = () => new URLSearchParams({ client_id: "client", redirect_uri: "https://client.example.test/callback", response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "test-state" });

describe("Byline MCP configuration and consent", () => {
  it("fails closed unless there is a valid opt-in, canonical origin and static client registration", () => {
    expect(mcpConfig({ ...env, BYLINE_MCP_ENABLED: "0" })).toBeNull();
    expect(mcpConfig({ ...env, BYLINE_NEWSROOM_URL: "http://desk.example.test" })).toBeNull();
    expect(mcpConfig({ ...env, BYLINE_MCP_CLIENTS: "bad" })).toBeNull();
    expect(mcpConfig({ ...env, BYLINE_MCP_CLIENTS: JSON.stringify([{ id: "client", name: "Test", redirectUris: ["https://user:pass@client.example.test/callback"] }]) })).toBeNull();
    expect(mcpConfig(env)?.resource).toBe("https://desk.example.test/mcp");
  });
  it("requires an exact registered redirect, S256 PKCE, single values, and the fixed resource and scope", () => {
    const config = mcpConfig(env)!;
    expect(authorization(params(), config)).toMatchObject({ scope: "byline:read", resource: config.resource });
    for (const [key, value] of [["redirect_uri", "https://client.example.test/callback/"], ["code_challenge_method", "plain"], ["scope", "byline:write"], ["resource", "https://other.example.test/mcp"], ["state", ""]]) {
      const query = params(); query.set(key, value); expect(authorization(query, config)).toBeNull();
    }
    const duplicate = params(); duplicate.append("redirect_uri", "https://client.example.test/callback");
    expect(authorization(duplicate, config)).toBeNull();
  });
  it("requires explicit per-client write opt-in, both scopes, and binds consent to the granted scope", () => {
    const query = params();
    query.set("scope", MCP_READ_WRITE);
    expect(authorization(query, mcpConfig(env)!)).toBeNull();
    const config = mcpConfig({ ...env, BYLINE_MCP_CLIENTS: JSON.stringify([{ id: "client", name: "Test", redirectUris: ["https://client.example.test/callback"], allowWrite: true }]) })!;
    expect(authorization(query, config)?.scope).toBe(MCP_READ_WRITE);
    query.set("scope", "byline:write byline:read");
    const write = authorization(query, config)!;
    expect(write.scope).toBe(MCP_READ_WRITE);
    const read = authorization(params(), config)!;
    expect(validConsent(consentTicket(read, 7, "secret"), write, 7, "secret")).toBe(false);
    query.set("scope", "byline:write");
    expect(authorization(query, config)).toBeNull();
  });
  it("binds approval to all request parameters, account, expiry and installation", () => {
    const request = authorization(params(), mcpConfig(env)!)!;
    const token = consentTicket(request, 7, "test-secret", 2000);
    expect(validConsent(token, request, 7, "test-secret", 1000)).toBe(true);
    expect(validConsent(token, request, 8, "test-secret", 1000)).toBe(false);
    expect(validConsent(token, { ...request, state: "changed" }, 7, "test-secret", 1000)).toBe(false);
    expect(validConsent(token, request, 7, "other-secret", 1000)).toBe(false);
    expect(validConsent(token, request, 7, "test-secret", 2000)).toBe(false);
  });
});
