import config from "@payload-config";
import { getPayload } from "payload";
import { allowedOrigins, EMBEDDED_PORT } from "./config";
import { CollabServer } from "./server";

/**
 * Writing together inside the newsroom's own web process, so a deploy needs no
 * second service and no proxy route: next.config.mjs forwards
 * /api/byline/collab (and its WebSockets) here. A newsroom that runs
 * `npm run collab` elsewhere and sets BYLINE_COLLAB_URL skips this.
 */
export async function startEmbeddedCollaboration(): Promise<void> {
  if (process.env.NODE_ENV !== "production" || process.env.BYLINE_COLLAB_URL?.trim()) return;
  const payload = await getPayload({ config });
  // Every browser would be refused, and a Story shared then couldn't be written in.
  if (!allowedOrigins().size) {
    payload.logger.warn("[collab] Set BYLINE_NEWSROOM_URL to write together.");
    return;
  }
  const server = new CollabServer({ payload, port: EMBEDDED_PORT, host: "127.0.0.1" });
  try {
    await server.start();
  } catch (error) {
    payload.logger.error({ msg: "[collab] Could not start", error: String(error) });
    await server.stop();
    return;
  }
  payload.logger.info(`[collab] Listening inside the newsroom on ${EMBEDDED_PORT}`);
  // Best effort: every acknowledged change is already in the database.
  process.once("SIGTERM", () => void server.stop());
}
