import OAuth2Server from "@node-oauth/oauth2-server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createLocalReq, type Payload } from "payload";
import { newsroomUser } from "../access/user";
import { newsroomTimeZone } from "../domain/dates";
import { screenContext } from "../newsroom/screen-models";
import { authorization, digest, CONSENT_PATH, MCP_SCOPE, MCP_WRITE_SCOPE, normalizedScopes, scopesFor, validConsent, type McpConfig } from "./config";
import { activeAccount, oauthServer, revokeConnection } from "./oauth";
import { createBylineServer } from "./tools";

const PRIVATE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(value, { status, headers: { ...PRIVATE, ...headers } });
export const unavailable = () => json({ error: "not_found" }, 404);
const invalid = () => json({ error: "invalid_request" }, 400);
const unauthorized = (config: McpConfig) => json({ error: "invalid_token" }, 401, {
  "WWW-Authenticate": `Bearer resource_metadata="${config.origin}/.well-known/oauth-protected-resource/mcp"`
});

export function resourceMetadata(config: McpConfig) {
  return json({ resource: config.resource, authorization_servers: [config.origin], scopes_supported: scopesFor(config.clients.some((client) => client.allowWrite === true)), bearer_methods_supported: ["header"] });
}
export function authorizationMetadata(config: McpConfig) {
  return json({
    issuer: config.origin, authorization_endpoint: `${config.origin}/mcp/authorize`, token_endpoint: `${config.origin}/mcp/token`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], scopes_supported: scopesFor(config.clients.some((client) => client.allowWrite === true)),
    token_endpoint_auth_methods_supported: ["none", "client_secret_basic", "client_secret_post"]
  });
}

function oauthRequest(request: Request, form: Record<string, string> = {}, query: Record<string, string> = {}) {
  const headers = Object.fromEntries(request.headers);
  // The Fetch API may omit Content-Length (e.g. chunked clients). The OAuth
  // library expects Node-style body metadata; all fields have already been
  // parsed and bounded by form().
  if (Object.keys(form).length) headers["content-length"] = String(Buffer.byteLength(new URLSearchParams(form).toString()));
  return new OAuth2Server.Request({ method: request.method, headers, body: form, query });
}
function redirect(location: string) { return new Response(null, { status: 303, headers: { ...PRIVATE, Location: location } }); }

/** Bound form bodies including chunked requests; duplicate OAuth parameters are
 * rejected rather than letting different validators see different values. */
async function form(request: Request): Promise<URLSearchParams | null> {
  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") return null;
  if (Number(request.headers.get("content-length")) > 8192 || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8192) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const params = new URLSearchParams(text);
    return [...new Set(params.keys())].some((key) => params.getAll(key).length !== 1) ? null : params;
  } catch { return null; }
}

export function beginAuthorization(request: Request, config: McpConfig, adminPath: string) {
  const auth = authorization(new URL(request.url).searchParams, config);
  if (!auth) return invalid();
  const path = `${adminPath}${CONSENT_PATH}?${new URLSearchParams(auth)}`;
  // The newsroom login deliberately bounds its return address.
  return path.length <= 1000 ? redirect(path) : invalid();
}

async function browserAccount(payload: Payload, request: Request, config: McpConfig) {
  if (request.headers.get("origin") !== config.origin) return null;
  // Never treat an MCP bearer credential as a browser login or consent.
  const { user } = await payload.auth({ headers: new Headers({ cookie: request.headers.get("cookie") ?? "", origin: config.origin, DisableAutologin: "true" }) });
  return newsroomUser(user);
}

export async function finishAuthorization(payload: Payload, request: Request, config: McpConfig) {
  const user = await browserAccount(payload, request, config);
  if (!user) return json({ error: "access_denied" }, 403);
  const params = await form(request);
  const auth = params && authorization(params, config);
  if (!auth || !params || !validConsent(params.get("ticket") ?? "", auth, user.id, payload.secret)) return invalid();
  if (params.get("decision") === "deny") {
    const target = new URL(auth.redirect_uri);
    target.searchParams.set("error", "access_denied");
    target.searchParams.set("state", auth.state);
    return redirect(target.href);
  }
  if (params.get("decision") !== "approve") return invalid();
  const response = new OAuth2Server.Response();
  try {
    await oauthServer(payload, config, "authorize").authorize(oauthRequest(request, {}, auth), response, {
      authenticateHandler: { handle: async () => ({ id: Number(user.id) }) }
    });
    const location = response.headers?.location;
    return typeof location === "string" ? redirect(location) : json({ error: "server_error" }, 500);
  } catch { return json({ error: "authorization_failed" }, 400); }
}

export async function exchangeToken(payload: Payload, request: Request, config: McpConfig) {
  const params = await form(request);
  if (!params || (params.has("scope") && !normalizedScopes(params.get("scope")!)) || (params.has("resource") && params.get("resource") !== config.resource)) return invalid();
  const response = new OAuth2Server.Response();
  try {
    await oauthServer(payload, config, "token").token(oauthRequest(request, Object.fromEntries(params)), response);
    return json(response.body);
  } catch (error) {
    if (error instanceof OAuth2Server.OAuthError && error.code < 500) {
      return json({ error: error.name }, error.code, response.headers?.["www-authenticate"] ? { "WWW-Authenticate": response.headers["www-authenticate"] } : {});
    }
    return json({ error: "server_error" }, 500);
  }
}

export async function disconnect(payload: Payload, request: Request, config: McpConfig, adminPath: string) {
  const user = await browserAccount(payload, request, config);
  if (!user) return json({ error: "access_denied" }, 403);
  const params = await form(request);
  const id = params?.get("id");
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) return invalid();
  await revokeConnection(payload, Number(user.id), id);
  return redirect(adminPath + CONSENT_PATH);
}

export async function handleMcp(payload: Payload, request: Request, config: McpConfig) {
  const origin = request.headers.get("origin");
  if (origin && origin !== config.origin) return json({ error: "origin_not_allowed" }, 403);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, { Allow: "POST" });
  // Separate OAuth audience; no browser cookies, Payload JWT, or build token.
  if (!/^Bearer [A-Za-z0-9_-]{43}$/i.test(request.headers.get("authorization") ?? "")) return unauthorized(config);
  const response = new OAuth2Server.Response();
  let auth: OAuth2Server.Token;
  try {
    auth = await oauthServer(payload, config, "token").authenticate(oauthRequest(request), response, { scope: [MCP_SCOPE] });
  } catch { return unauthorized(config); }
  const user = await activeAccount(payload, auth.user.id);
  if (!user) return unauthorized(config);
  const req = await createLocalReq({ user }, payload);
  const ctx = screenContext(req, newsroomTimeZone());
  // No per-client or global context retains an actor across requests.
  const handler = createMcpHandler(() => createBylineServer(ctx, { write: auth.scope?.includes(MCP_WRITE_SCOPE) === true, grantId: auth.user.grantId, accessHash: digest(auth.accessToken) }), { maxRequestBodySize: 64 * 1024, maxSubscriptions: 0, responseMode: "json" });
  const result = await handler.fetch(request);
  // Disallow long-lived subscriptions; the catalog contains only finite tools.
  const headers = new Headers(result.headers);
  for (const [key, value] of Object.entries(PRIVATE)) headers.set(key, value);
  return new Response(result.body, { status: result.status, headers });
}
