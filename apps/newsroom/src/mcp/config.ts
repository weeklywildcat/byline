import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { validatedNewsroomOrigin } from "../auth/config";
import { APPLICATION_ICONS } from "../activity/attribution";

export const MCP_EVENTS_SCOPE = "byline:events";
export const MCP_SCOPE = "byline:read";
export const MCP_WRITE_SCOPE = "byline:write";
export const MCP_READ_WRITE = `${MCP_SCOPE} ${MCP_WRITE_SCOPE}` as const;
export const MCP_PUBLISH_SCOPE = "byline:publish";
export const MCP_REPORTING_SCOPE = "byline:reporting";
export const MCP_MANAGE_SCOPE = "byline:manage";
export const MCP_POLLS_SCOPE = "byline:polls";
export const MCP_POLL_RESULTS_SCOPE = "byline:poll-results";
export const advancedScopes = [MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_MANAGE_SCOPE, MCP_POLLS_SCOPE, MCP_POLL_RESULTS_SCOPE] as const;
export type AdvancedScope = typeof advancedScopes[number];
export type ScopeFlags = { writeEnabled: boolean; publishEnabled?: boolean; reportingEnabled?: boolean; manageEnabled?: boolean; pollsEnabled?: boolean; pollResultsEnabled?: boolean; eventsEnabled?: boolean };
export const scopesFor = (write: boolean, flags?: ScopeFlags) => [
  MCP_SCOPE, ...(write ? [MCP_WRITE_SCOPE, ...(flags?.publishEnabled ? [MCP_PUBLISH_SCOPE] : []),
    ...(flags?.reportingEnabled ? [MCP_REPORTING_SCOPE] : []), ...(flags?.manageEnabled ? [MCP_MANAGE_SCOPE] : []), ...(flags?.pollsEnabled ? [MCP_POLLS_SCOPE] : []), ...(flags?.pollResultsEnabled ? [MCP_POLL_RESULTS_SCOPE] : [])] : []), ...(flags?.eventsEnabled ? [MCP_EVENTS_SCOPE] : [])
];
export const flagsFor = (scopes: readonly string[] = []) => ({
  writeEnabled: scopes.includes(MCP_WRITE_SCOPE), publishEnabled: scopes.includes(MCP_PUBLISH_SCOPE),
  reportingEnabled: scopes.includes(MCP_REPORTING_SCOPE), manageEnabled: scopes.includes(MCP_MANAGE_SCOPE), pollsEnabled: scopes.includes(MCP_POLLS_SCOPE), pollResultsEnabled: scopes.includes(MCP_POLL_RESULTS_SCOPE), eventsEnabled: scopes.includes(MCP_EVENTS_SCOPE)
});
export function normalizedScopes(scope: string | undefined): string | null {
  if (scope === undefined) return MCP_SCOPE;
  const values = scope.split(" ");
  const flags = flagsFor(values);
  const canonical = scopesFor(flags.writeEnabled, flags);
  return values.length === canonical.length && canonical.every((value) => values.includes(value)) ? canonical.join(" ") : null;
}
export function clientScopes(client: RegisteredClient) {
  return scopesFor(client.allowWrite === true, { writeEnabled: client.allowWrite === true, publishEnabled: client.allowPublish, reportingEnabled: client.allowReporting, manageEnabled: client.allowManage, pollsEnabled: client.allowPolls, pollResultsEnabled: client.allowPollResults, eventsEnabled: client.allowEvents });
}
export function supportedScopes(config: McpConfig) {
  return [...new Set(config.clients.flatMap(clientScopes))];
}
export const MCP_PATH = "/mcp";
export const CONSENT_PATH = "/connected-apps";

const redirectUri = z.string().max(500).refine((value) => {
  try {
    const url = new URL(value);
    return !url.username && !url.password && !url.hash &&
      (url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)));
  } catch { return false; }
});
const clientSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9._~-]{1,100}$/),
  name: z.string().trim().min(1).max(100),
  redirectUris: z.array(redirectUri).min(1).max(10),
  secret: z.string().regex(/^[\x21-\x7e]{32,256}$/).optional(),
  allowEvents: z.boolean().optional(),
  allowWrite: z.boolean().optional(),
  allowPublish: z.boolean().optional(),
  allowReporting: z.boolean().optional(),
  allowManage: z.boolean().optional(),
  allowPolls: z.boolean().optional(),
  allowPollResults: z.boolean().optional(),
  /** How Byline shows this connection in activity. Defaults from the client (docs/newsroom-activity.md#attribution). */
  icon: z.enum(APPLICATION_ICONS).optional()
});
export const CHATGPT_CLIENT_ID = "https://chatgpt.com/oauth/client.json";
const chatgptSchema = clientSchema.pick({
  allowEvents: true, allowWrite: true, allowPublish: true, allowReporting: true, allowManage: true, allowPolls: true, allowPollResults: true
}).extend({ metadataUrl: z.string().max(100).regex(/^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/).default(CHATGPT_CLIENT_ID) });
export type RegisteredClient = z.infer<typeof clientSchema> & { metadataUrl?: string };

/** Opt-in registration. Dynamic metadata is limited to the operator-configured ChatGPT URL. */
export function mcpConfig(env: Record<string, string | undefined> = process.env) {
  const origin = validatedNewsroomOrigin(env);
  if (!origin || env.BYLINE_MCP_ENABLED !== "1") return null;
  try {
    const clients: RegisteredClient[] = z.array(clientSchema).max(30).parse(JSON.parse(env.BYLINE_MCP_CLIENTS ?? "[]"));
    if (env.BYLINE_MCP_CHATGPT) {
      const chatgpt = chatgptSchema.parse(JSON.parse(env.BYLINE_MCP_CHATGPT));
      clients.push({ ...chatgpt, id: chatgpt.metadataUrl, name: "ChatGPT", redirectUris: [] });
    }
    if (!clients.length) return null;
    if (new Set(clients.map((client) => client.id)).size !== clients.length) return null;
    // Events require a dedicated encryption key; never advertise a capability we cannot safely store.
    if ((env.BYLINE_INTEGRATIONS_SECRET?.length ?? 0) < 32) {
      for (const client of clients) client.allowEvents = false;
    }
    return { origin: origin.origin, resource: new URL(MCP_PATH, origin).href, clients };
  } catch { return null; }
}
export type McpConfig = NonNullable<ReturnType<typeof mcpConfig>>;
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const secretMatches = (left: string, right: string) => timingSafeEqual(Buffer.from(digest(left), "hex"), Buffer.from(digest(right), "hex"));

const authorizeSchema = z.strictObject({
  client_id: z.string().max(100),
  redirect_uri: redirectUri,
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal("S256"),
  state: z.string().min(1).max(200),
  scope: z.string().refine((value) => normalizedScopes(value) === value),
  resource: z.string().max(500)
});
export type Authorization = z.infer<typeof authorizeSchema>;
export function authorization(params: URLSearchParams, config: McpConfig): Authorization | null {
  const fields = Object.keys(authorizeSchema.shape);
  if (fields.some((key) => params.getAll(key).length > 1)) return null;
  const parsed = authorizeSchema.safeParse({
    ...Object.fromEntries(fields.filter((key) => params.has(key)).map((key) => [key, params.get(key)])),
    scope: normalizedScopes(params.get("scope") ?? undefined),
    resource: params.get("resource") ?? config.resource
  });
  if (!parsed.success || parsed.data.resource !== config.resource) return null;
  const client = config.clients.find((candidate) => candidate.id === parsed.data.client_id);
  return client?.redirectUris.includes(parsed.data.redirect_uri) && parsed.data.scope.split(" ").every((scope) => clientScopes(client).includes(scope)) ? parsed.data : null;
}

export function consentTicket(request: Authorization, userId: string | number, secret: string, expiresAt = Date.now() + 5 * 60_000) {
  const signature = createHmac("sha256", secret).update(JSON.stringify(["byline-mcp-consent-v1", String(userId), request, expiresAt])).digest("hex");
  return `${expiresAt}.${signature}`;
}
export function validConsent(ticket: string, request: Authorization, userId: string | number, secret: string, now = Date.now()) {
  const [expiry, signature, extra] = ticket.split(".");
  const expiresAt = Number(expiry);
  return extra === undefined && /^[a-f0-9]{64}$/.test(signature ?? "") && Number.isSafeInteger(expiresAt) &&
    expiresAt > now && expiresAt <= now + 5 * 60_000 &&
    secretMatches(ticket, consentTicket(request, userId, secret, expiresAt));
}
