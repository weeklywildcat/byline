/**
 * The collaboration process: `npm run collab -w @byline/newsroom`
 * (docs/collaborative-writing.md#running-it). Runs beside the newsroom with
 * the same environment; the proxy routes /api/byline/collab to it.
 */
import { getPayload } from "payload";
import config from "../src/payload.config";
import { collaborationMode, collaborationPort } from "../src/collab/config";
import { CollabServer } from "../src/collab/server";

const payload = await getPayload({ config });
if (collaborationMode() === "off") payload.logger.warn("[collab] BYLINE_COLLABORATION is off: no story will open a shared document, but the server will serve any that are already active.");

const server = new CollabServer({ payload, port: collaborationPort() });
const port = await server.start();
payload.logger.info(`[collab] Listening on ${port}`);

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  payload.logger.info(`[collab] ${signal}: storing open drafts and closing`);
  const force = setTimeout(() => process.exit(1), 25_000);
  try {
    await server.stop();
    await payload.destroy();
  } finally {
    clearTimeout(force);
    process.exit(0);
  }
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

// `payload run` exits as soon as this module finishes loading: stay loaded until a signal stops the server (shutdown exits).
await new Promise<never>(() => undefined);
