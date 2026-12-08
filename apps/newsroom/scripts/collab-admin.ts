/**
 * Operating collaborative writing (docs/collaborative-writing.md#rollback):
 *
 *   npm run collab:admin -w @byline/newsroom -- status
 *   npm run collab:admin -w @byline/newsroom -- retire-all
 *
 * `retire-all` saves every active shared draft into a Payload draft version,
 * then retires it, one Story at a time. Run it before turning
 * BYLINE_COLLABORATION off or rolling back the migration: nothing
 * synchronized is lost, and Stories go back to Payload's lock and autosave.
 */
import { createLocalReq, getPayload } from "payload";
import config from "../src/payload.config";
import { activeDocument, collabDb, collabDocuments, retireDocument } from "../src/collab/db";
import { checkpointStory } from "../src/collab/document";
import { inTransaction, lockRow } from "../src/db/locks";
import { eq } from "drizzle-orm";

const command = process.argv[2] ?? "status";
const payload = await getPayload({ config });
const db = await collabDb(payload);
const active = await db.select({ id: collabDocuments.id, storyId: collabDocuments.storyId, lastSeq: collabDocuments.lastSeq, materializedSeq: collabDocuments.materializedSeq }).from(collabDocuments).where(eq(collabDocuments.state, "active"));

if (command === "status") {
  console.log(`${active.length} active shared draft(s)`);
  for (const row of active) console.log(`  story ${row.storyId}: ${row.lastSeq - row.materializedSeq} change(s) since the last saved version`);
} else if (command === "retire-all") {
  let failed = 0;
  for (const row of active) {
    const req = await createLocalReq({}, payload);
    try {
      await inTransaction(req, async () => {
        await lockRow(req, "stories", row.storyId);
        await checkpointStory(req, row.storyId);
        const current = await activeDocument(await collabDb(payload, req), row.storyId, "main");
        if (current) await retireDocument(await collabDb(payload, req), current.id, "operator");
      });
      console.log(`story ${row.storyId}: saved and retired`);
    } catch (error) {
      failed += 1;
      console.error(`story ${row.storyId}: NOT retired (${String(error)})`);
    }
  }
  process.exitCode = failed ? 1 : 0;
} else {
  console.error(`Unknown command: ${command}`);
  process.exitCode = 2;
}
await payload.destroy();
process.exit();
