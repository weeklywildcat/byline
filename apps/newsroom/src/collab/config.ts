/**
 * Server-controlled switches for collaborative writing
 * (docs/collaborative-writing.md#rollout). On by default; editors change it on
 * the Review workflows screen, and BYLINE_COLLABORATION overrides them.
 *
 * - `off`: every Story uses Payload's lock and autosave, as before.
 * - `pilot`: only Stories whose plan has collaboration turned on.
 * - `on`: every Byline-editor Story (never archived HTML).
 */
export type CollaborationMode = "off" | "pilot" | "on";

export function configuredMode(env: NodeJS.ProcessEnv = process.env): CollaborationMode | null {
  const value = env.BYLINE_COLLABORATION?.trim().toLowerCase();
  return value === "on" || value === "pilot" || value === "off" ? value : null;
}

/** Where browsers connect. Defaults to the newsroom's own origin, routed to the collaboration process by the proxy. */
export function collaborationUrl(env: NodeJS.ProcessEnv = process.env): string {
  return env.BYLINE_COLLAB_URL?.trim() || "/api/byline/collab";
}

export const COLLAB_PATH = "/api/byline/collab";

/** Where the newsroom's own web process serves writing together. next.config.mjs forwards to the same port. */
export const EMBEDDED_PORT = 3012;

export function collaborationPort(env: NodeJS.ProcessEnv = process.env): number {
  const port = Number(env.BYLINE_COLLAB_PORT ?? 3012);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : 3012;
}

/** Origins a browser may open a collaboration socket from: the newsroom's, plus any listed (development). */
export function allowedOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const origins = new Set<string>();
  for (const value of [env.BYLINE_NEWSROOM_URL, env.NEXT_PUBLIC_SERVER_URL, ...(env.BYLINE_COLLAB_ALLOWED_ORIGINS ?? "").split(",")]) {
    if (!value?.trim()) continue;
    try {
      origins.add(new URL(value.trim()).origin);
    } catch {
      // Ignore malformed values; an empty set refuses every browser.
    }
  }
  return origins;
}

/** Limits per connection and document. Generous for writing; tight for anything else. */
export const COLLAB_LIMITS = {
  /** One Yjs update (a paste of a long article is well under this). */
  maxUpdateBytes: 2 * 1024 * 1024,
  /** One awareness update (cursor and identity). */
  maxAwarenessBytes: 16 * 1024,
  /** A whole document, as stored. */
  maxDocumentBytes: 32 * 1024 * 1024,
  /** Messages per connection per 10 seconds, and bytes. */
  messagesPerWindow: 600,
  bytesPerWindow: 8 * 1024 * 1024,
  windowMs: 10_000,
  /** Open sockets per account and per document. */
  connectionsPerUser: 12,
  connectionsPerDocument: 40,
  /** Permissions are checked again this often while connected. */
  recheckMs: 30_000,
  /** Materialize to a Payload draft after this pause in writing, and at least this often while writing. */
  checkpointIdleMs: 8_000,
  checkpointMaxMs: 60_000,
  /** Fold updates into the snapshot once this many have accumulated. */
  compactEvery: 400,
  /** Keep an empty room loaded this long after the last person leaves. */
  unloadAfterMs: 30_000
} as const;
