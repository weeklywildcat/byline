import { describe, expect, it, vi } from "vitest";
import { authorization, CHATGPT_CLIENT_ID, clientScopes, mcpConfig } from "../src/mcp/config";
import { resolveClient } from "../src/mcp/cimd";
import { discoverable, expandedReadMetadata, pollReadMetadata, toolMetadata } from "../src/mcp/tool-policy";
import { viewHtml } from "../src/mcp/ui-resources";

const env = { BYLINE_MCP_ENABLED: "1", BYLINE_NEWSROOM_URL: "https://desk.example.test" };
const callback = "https://chatgpt.com/connector_platform_oauth_redirect";
const document = (id: string, redirect = callback) => ({ client_id: id, redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "private_key_jwt", token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] });
const config = (metadataUrl = CHATGPT_CLIENT_ID) => mcpConfig({ ...env, BYLINE_MCP_CHATGPT: JSON.stringify({ metadataUrl, allowWrite: true, allowPollResults: true }) })!;
const query = (id: string, redirect_uri = callback) => new URLSearchParams({ client_id: id, redirect_uri, response_type: "code", code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "state", scope: "byline:read byline:write" });
const access = { write: true, grantId: "", accessHash: "" };

describe("ChatGPT CIMD", () => {
  it("requires explicit opt-in and exact trusted URL, and does not enable writes by default", () => {
    expect(mcpConfig(env)).toBeNull();
    expect(clientScopes(mcpConfig({ ...env, BYLINE_MCP_CHATGPT: "{}" })!.clients[0])).toEqual(["byline:read"]);
    for (const metadataUrl of ["http://chatgpt.com/oauth/client.json", "https://chatgpt.com.evil.test/oauth/client.json", "https://chatgpt.com/oauth/client.json?x=y", "https://127.0.0.1/oauth/client.json", "https://chatgpt.com/private"]) {
      expect(config(metadataUrl)).toBeNull();
    }
  });
  it("resolves only the operator-configured metadata and requires exact callback and scope", async () => {
    const settings = config();
    const fetcher = vi.fn(async () => Response.json(document(CHATGPT_CLIENT_ID)));
    expect(authorization(query(CHATGPT_CLIENT_ID), settings)).toBeNull();
    expect(await resolveClient(settings, "https://evil.example.test/client.json", fetcher)).toBe(settings);
    expect(fetcher).not.toHaveBeenCalled();
    const resolved = (await resolveClient(settings, CHATGPT_CLIENT_ID, fetcher))!;
    expect(fetcher).toHaveBeenCalledWith(CHATGPT_CLIENT_ID, expect.objectContaining({ redirect: "error", credentials: "omit" }));
    expect(authorization(query(CHATGPT_CLIENT_ID), resolved)).toMatchObject({ redirect_uri: callback, scope: "byline:read byline:write" });
    expect(authorization(query(CHATGPT_CLIENT_ID, callback + "/"), resolved)).toBeNull();
    const forbidden = query(CHATGPT_CLIENT_ID); forbidden.set("scope", "byline:read byline:write byline:publish");
    expect(authorization(forbidden, resolved)).toBeNull();
    await resolveClient(settings, CHATGPT_CLIENT_ID, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("fails closed for wrong identity, external redirects, incompatible auth and oversized metadata", async () => {
    const id = "https://chatgpt.com/oauth/test-invalid/client.json";
    for (const body of [
      document("https://evil.test/client.json"),
      document(id, "https://evil.test/callback"),
      { ...document(id), token_endpoint_auth_methods_supported: ["private_key_jwt"] },
      { ...document(id), padding: "x".repeat(33000) }
    ]) expect(await resolveClient(config(id), id, async () => Response.json(body))).toBeNull();
    expect(await resolveClient(config(id), id, async () => { throw new Error("unavailable"); })).toBeNull();
  });
});

describe("ChatGPT tool descriptors and views", () => {
  it("marks OAuth scopes and filters role-specific operations", () => {
    expect(toolMetadata().securitySchemes).toEqual([{ type: "oauth2", scopes: ["byline:read"] }]);
    expect(expandedReadMetadata("story_notes_list").securitySchemes[0].scopes).toEqual(["byline:read", "byline:write", "byline:reporting"]);
    expect(pollReadMetadata("poll_results_get", access)).toMatchObject({ ui: { resourceUri: "ui://byline/poll-results.html" }, securitySchemes: [{ scopes: ["byline:read", "byline:write", "byline:poll-results"] }] });
    expect(discoverable("story_publish", { ...access, role: "staff" })).toBe(false);
    expect(discoverable("poll_delete", { ...access, role: "editor" })).toBe(false);
    expect(discoverable("story_publish", { ...access, role: "editor" })).toBe(true);
    expect(discoverable("story_draft_get", { ...access, role: "staff" })).toBe(true);
    expect(discoverable("story_publish", access)).toBe(true);
  });
  it("uses the standard host bridge and static safe rendering in each HTML resource", () => {
    for (const name of ["newsroom_today", "story_draft_get", "poll_results_get"] as const) {
      const html = viewHtml(name);
      expect(html).toContain("ui/initialize");
      expect(html).toContain("ui/notifications/tool-result");
      expect(html).toContain("textContent");
      expect(html).not.toContain("innerHTML");
      expect(html).not.toContain("fetch(");
      expect(() => new Function(html.match(/<script>([\s\S]*)<\/script>/)![1])).not.toThrow();
    }
  });
});
