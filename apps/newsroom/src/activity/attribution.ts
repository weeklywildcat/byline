import type { PayloadRequest } from "payload";
import { requestUser } from "../access/user";

/**
 * Who did something, and through what (docs/newsroom-activity.md#attribution).
 *
 * - **direct**: a signed-in person, in Byline.
 * - **integration**: a signed-in person, through a connected MCP application.
 *   The application is the registered OAuth client of the grant that
 *   authenticated the request, never a name the client sends, a header or a
 *   tool argument. For a public client this identifies the registered
 *   connection used, not cryptographic proof of the calling service.
 * - **system**: Byline itself (a job, a scheduled publication). Never a person.
 *
 * Records written before attribution existed have no origin: they read as
 * "unknown" and are never back-filled with a guess.
 */
export const ACTIVITY_ORIGINS = ["direct", "integration", "system"] as const;
export type ActivityOrigin = (typeof ACTIVITY_ORIGINS)[number];

/** The bundled icons. Any other registered client gets the generic one. */
export const APPLICATION_ICONS = ["chatgpt", "claude", "generic"] as const;
export type ApplicationIcon = (typeof APPLICATION_ICONS)[number];

/** What a record keeps about the application, so attribution survives the app being disconnected or unregistered. */
export type ApplicationIdentity = { id: string; name: string; icon: ApplicationIcon };

export type Attribution = {
  origin: ActivityOrigin;
  application: ApplicationIdentity | null;
  /** For a system action someone arranged (a scheduled publication): who arranged it. Never the actor. */
  onBehalfOf: number | null;
};

/** Hosts whose redirect URIs only Claude's connector uses. */
const CLAUDE_HOSTS = new Set(["claude.ai", "claude.com"]);

const ID_LIMIT = 100;
const NAME_LIMIT = 100;

/** A registered client as the operator configured it (`BYLINE_MCP_CLIENTS` / `BYLINE_MCP_CHATGPT`). */
export type RegisteredApplication = { id: string; name: string; redirectUris: readonly string[]; metadataUrl?: string; icon?: ApplicationIcon };

function onlyClaudeRedirects(uris: readonly string[]): boolean {
  if (!uris.length) return false;
  return uris.every((uri) => {
    try {
      const url = new URL(uri);
      return url.protocol === "https:" && CLAUDE_HOSTS.has(url.hostname);
    } catch {
      return false;
    }
  });
}

/**
 * The identity a registered client is shown with. The operator's explicit
 * `icon` wins; the configured ChatGPT client (fetched from chatgpt.com's
 * metadata document) is ChatGPT; a client that can only redirect to Claude's
 * hosts is Claude; anything else is a generic application.
 */
export function applicationIdentity(client: RegisteredApplication): ApplicationIdentity {
  const icon: ApplicationIcon = client.icon ?? (client.metadataUrl ? "chatgpt" : onlyClaudeRedirects(client.redirectUris) ? "claude" : "generic");
  return { id: client.id.slice(0, ID_LIMIT), name: client.name.trim().slice(0, NAME_LIMIT) || "Connected app", icon };
}

const INTEGRATION = "bylineIntegration";
const SCHEDULED_BY = "bylineScheduledBy";

function isIdentity(value: unknown): value is ApplicationIdentity {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return typeof row.id === "string" && typeof row.name === "string" && (APPLICATION_ICONS as readonly string[]).includes(String(row.icon));
}

/**
 * Marks a request as acting through `application`. Only the MCP transport calls
 * this, with the client of the authenticated grant; nothing a caller sends can
 * reach it.
 */
export function actThroughApplication(req: PayloadRequest, application: ApplicationIdentity): void {
  req.context[INTEGRATION] = Object.freeze({ ...application });
}

/** Marks a write as Payload's scheduled publish job running for `scheduledBy` (see scheduled-publication.ts). */
export function actAsScheduledJob(req: PayloadRequest, scheduledBy: number | null): void {
  req.context[SCHEDULED_BY] = scheduledBy ?? 0;
}

export function attributionFor(req: Pick<PayloadRequest, "user" | "context">): Attribution {
  const user = requestUser(req);
  const scheduled = req.context?.[SCHEDULED_BY];
  if (typeof scheduled === "number") return { origin: "system", application: null, onBehalfOf: scheduled > 0 ? scheduled : null };
  if (!user) return { origin: "system", application: null, onBehalfOf: null };
  const application = req.context?.[INTEGRATION];
  return isIdentity(application) ? { origin: "integration", application, onBehalfOf: null } : { origin: "direct", application: null, onBehalfOf: null };
}

/** The responsible account for a write: the signed-in person, or nobody for Byline's own work. */
export function actorFor(req: Pick<PayloadRequest, "user" | "context">): number | null {
  if (attributionFor(req).origin === "system") return null;
  return Number(requestUser(req)?.id) || null;
}

/** As stored on a record (`origin`, `application.{clientId,name,icon}`; Payload reserves `id` inside a group). */
export function attributionData(req: Pick<PayloadRequest, "user" | "context">) {
  const { origin, application } = attributionFor(req);
  return { origin, application: { clientId: application?.id ?? null, name: application?.name ?? null, icon: application?.icon ?? null } };
}

/** The stored fields every attributed record carries. Read-only: only hooks write them. */
export const attributionFields = (prefix = "") => [
  {
    name: `${prefix}${prefix ? "Origin" : "origin"}`, type: "select" as const, admin: { hidden: true },
    options: ACTIVITY_ORIGINS.map((value) => ({ value, label: value[0]!.toUpperCase() + value.slice(1) })),
    access: { create: () => false, update: () => false }
  },
  {
    name: `${prefix}${prefix ? "Application" : "application"}`, type: "group" as const, admin: { hidden: true },
    access: { create: () => false, update: () => false },
    fields: [
      { name: "clientId", type: "text" as const, maxLength: ID_LIMIT },
      { name: "name", type: "text" as const, maxLength: NAME_LIMIT },
      { name: "icon", type: "select" as const, options: APPLICATION_ICONS.map((value) => ({ value, label: value })) }
    ]
  }
];

/** A stored attribution back as the read model's shape; a record without an origin is "unknown". */
export function storedAttribution(origin: unknown, application: unknown): { origin: ActivityOrigin | "unknown"; application: ApplicationIdentity | null } {
  const known = (ACTIVITY_ORIGINS as readonly string[]).includes(String(origin)) ? (origin as ActivityOrigin) : "unknown";
  const app = application && typeof application === "object" ? application as Record<string, unknown> : null;
  const identity = app && typeof app.clientId === "string" && app.clientId && typeof app.name === "string"
    ? { id: app.clientId, name: app.name, icon: (APPLICATION_ICONS as readonly string[]).includes(String(app.icon)) ? app.icon as ApplicationIcon : "generic" as const }
    : null;
  return { origin: known, application: known === "integration" ? identity : null };
}
