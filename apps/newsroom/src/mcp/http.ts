import OAuth2Server from "@node-oauth/oauth2-server";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { createLocalReq, type Payload } from "payload";
import { newsroomUser } from "../access/user";
import { newsroomTimeZone } from "../domain/dates";
import { screenContext } from "../newsroom/screen-models";
import { authorization, clientScopes, digest, CONSENT_PATH, MCP_SCOPE, flagsFor, normalizedScopes, supportedScopes, validConsent, type McpConfig } from "./config";
import { activeAccount, oauthServer, revokeConnection } from "./oauth";
import { createBylineServer } from "./tools";
import { actThroughApplication, applicationIdentity } from "../activity/attribution";
import { resolveClient } from "./cimd";

const PRIVATE = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" };
const json = (value: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(value, { status, headers: { ...PRIVATE, ...headers } });
export const unavailable = () => json({ error: "not_found" }, 404);
const invalid = () => json({ error: "invalid_request" }, 400);
const unauthorized = (config: McpConfig) => json({ error: "invalid_token" }, 401, {
  "WWW-Authenticate": `Bearer resource_metadata="${config.origin}/.well-known/oauth-protected-resource/mcp"`
});

export function resourceMetadata(config: McpConfig) {
  return json({ resource: config.resource, authorization_servers: [config.origin], scopes_supported: supportedScopes(config), bearer_methods_supported: ["header"] });
}
export function authorizationMetadata(config: McpConfig) {
  return json({
    issuer: config.origin, authorization_endpoint: `${config.origin}/mcp/authorize`, token_endpoint: `${config.origin}/mcp/token`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"], scopes_supported: supportedScopes(config),
    authorization_response_iss_parameter_supported: true,
    ...(config.clients.some((client) => client.metadataUrl) ? { client_id_metadata_document_supported: true } : {}),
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

export async function beginAuthorization(request: Request, config: McpConfig, adminPath: string) {
  const query = new URL(request.url).searchParams;
  const resolved = await resolveClient(config, query.get("client_id"));
  const auth = resolved && authorization(query, resolved);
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
  const resolved = params && await resolveClient(config, params.get("client_id"));
  const auth = params && resolved && authorization(params, resolved);
  if (!auth || !params || !resolved || !validConsent(params.get("ticket") ?? "", auth, user.id, payload.secret)) return invalid();
  if (params.get("decision") === "deny") {
    const target = new URL(auth.redirect_uri);
    target.searchParams.set("error", "access_denied");
    target.searchParams.set("state", auth.state);
    target.searchParams.set("iss", config.origin);
    return redirect(target.href);
  }
  if (params.get("decision") !== "approve") return invalid();
  const response = new OAuth2Server.Response();
  try {
    await oauthServer(payload, resolved, "authorize").authorize(oauthRequest(request, {}, auth), response, {
      authenticateHandler: { handle: async () => ({ id: Number(user.id) }) }
    });
    const location = response.headers?.location;
    if (typeof location !== "string") return json({ error: "server_error" }, 500);
    const target = new URL(location);
    target.searchParams.set("iss", config.origin);
    return redirect(target.href);
  } catch { return json({ error: "authorization_failed" }, 400); }
}

export async function exchangeToken(payload: Payload, request: Request, config: McpConfig) {
  const params = await form(request);
  if (!params || (params.has("scope") && !normalizedScopes(params.get("scope")!)) || (params.has("resource") && params.get("resource") !== config.resource)) return invalid();
  if (params.has("client_assertion") || params.has("client_assertion_type")) return json({ error: "invalid_client" }, 400);
  const client = config.clients.find((entry) => entry.id === params.get("client_id"));
  if (client?.metadataUrl && (request.headers.has("authorization") || params.has("client_secret"))) return json({ error: "invalid_client" }, 400);
  const response = new OAuth2Server.Response();
  try {
    const resolved = await resolveClient(config, params.get("client_id"));
    if (!resolved) return json({ error: "invalid_client" }, 400);
    await oauthServer(payload, resolved, "token").token(oauthRequest(request, Object.fromEntries(params)), response);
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
  // ChatGPT discovers authenticated tool descriptors before connecting an account.
  // The guest catalog cannot invoke any tool or access any newsroom data.
  const chatgpt = config.clients.find((client) => client.metadataUrl);
  if (!request.headers.has("authorization") && chatgpt) {
    const flags = flagsFor(clientScopes(chatgpt));
    return serve(request, () => createBylineServer(null, { write: flags.writeEnabled, ...flags, grantId: "", accessHash: "" }, config.origin));
  }
  if (!/^Bearer [A-Za-z0-9_-]{43}$/i.test(request.headers.get("authorization") ?? "")) return unauthorized(config);
  const response = new OAuth2Server.Response();
  let auth: OAuth2Server.Token;
  try {
    auth = await oauthServer(payload, config, "token").authenticate(oauthRequest(request), response, { scope: [MCP_SCOPE] });
  } catch { return unauthorized(config); }
  const user = await activeAccount(payload, auth.user.id);
  if (!user) return unauthorized(config);
  // Attribution is the grant's registered client (stored with the grant), never
  // the name the client announces, a header or a tool argument.
  const registered = config.clients.find((client) => client.id === auth.client.id);
  if (!registered) return unauthorized(config);
  const application = applicationIdentity(registered);
  const req = await createLocalReq({ user }, payload);
  actThroughApplication(req, application);
  const ctx = screenContext(req, newsroomTimeZone());
  // No per-client or global context retains an actor across requests.
  return serve(request, () => createBylineServer(ctx, { write: flagsFor(auth.scope).writeEnabled, ...flagsFor(auth.scope), grantId: auth.user.grantId, accessHash: digest(auth.accessToken), role: ctx.user.role, application }, config.origin));
}

async function serve(request: Request, server: () => ReturnType<typeof createBylineServer>) {
  const handler = createMcpHandler(server, { maxRequestBodySize: 64 * 1024, maxSubscriptions: 0, responseMode: "json" });
  const result = await handler.fetch(request);
  // Disallow long-lived subscriptions; the catalog contains only finite tools.
  const headers = new Headers(result.headers);
  for (const [key, value] of Object.entries(PRIVATE)) headers.set(key, value);
  return new Response(result.body, { status: result.status, headers });
}
