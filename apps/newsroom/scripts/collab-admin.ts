/**
 * Operating collaborative writing (docs/collaborative-writing.md#rollback):
 *
 *   npm run collab:admin -w @byline/newsroom -- status
 *   npm run collab:admin -w @byline/newsroom -- retire-all
 *
 * `retire-all` saves every active shared draft into a Payload draft version,
 * then retires it, one Story at a time: nothing synchronized is lost, and
 * Stories go back to Payload's lock and autosave. Set BYLINE_COLLABORATION=off
 * and restart both processes *first*, or opening a Story starts a new one
 * behind it; it keeps going until none are left and says so when it can't.
 */
import { createLocalReq, getPayload } from "payload";
import config from "../src/payload.config";
import { collaborationMode } from "../src/collab/config";
import { activeDocument, collabDb, collabDocuments, retireDocument } from "../src/collab/db";
import { checkpointStory } from "../src/collab/document";
import { inTransaction, lockRow } from "../src/db/locks";
import { eq } from "drizzle-orm";

const command = process.argv[2] ?? "status";
const payload = await getPayload({ config });
const db = await collabDb(payload);
const listActive = () => db.select({ id: collabDocuments.id, storyId: collabDocuments.storyId, key: collabDocuments.key, lastSeq: collabDocuments.lastSeq, materializedSeq: collabDocuments.materializedSeq }).from(collabDocuments).where(eq(collabDocuments.state, "active"));

if (command === "status") {
  const active = await listActive();
  console.log(`${active.length} active shared draft(s)`);
  for (const row of active) console.log(`  story ${row.storyId}: ${row.lastSeq - row.materializedSeq} change(s) since the last saved version`);
} else if (command === "retire-all") {
  if (collaborationMode() !== "off") console.warn("BYLINE_COLLABORATION is not off here. If it is on in the running newsroom, stories can be shared again behind this command.");
  const failed = new Set<number>();
  // Two passes: a draft someone opened while the first ran is caught by the second.
  for (let pass = 0; pass < 2; pass += 1) for (const row of (await listActive()).filter((entry) => !failed.has(entry.id))) {
    const req = await createLocalReq({}, payload);
    try {
      await inTransaction(req, async () => {
        await lockRow(req, "stories", row.storyId);
        await checkpointStory(req, row.storyId, { key: row.key });
        const current = await activeDocument(await collabDb(payload, req), row.storyId, row.key, { lock: true });
        if (current) await retireDocument(await collabDb(payload, req), current.id, "operator");
      });
      console.log(`story ${row.storyId}: saved and retired`);
    } catch (error) {
      failed.add(row.id);
      console.error(`story ${row.storyId}: NOT retired (${String(error)})`);
    }
  }
  const left = await listActive();
  console.log(left.length ? `${left.length} shared draft(s) are still open. Turn BYLINE_COLLABORATION off, restart, and run this again.` : "No shared drafts are open.");
  process.exitCode = left.length ? 1 : 0;
} else {
  console.error(`Unknown command: ${command}`);
  process.exitCode = 2;
}
await payload.destroy();
process.exit();
