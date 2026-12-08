/** A private, reviewed manifest is passed to this operator-only CLI, never checked into Git.
 * Dry-run is default. Apply/rollback must be explicitly requested. See docs/newsroom-activity.md.
 */
import { readFile } from "node:fs/promises";
import { getPayload } from "payload";
import config from "../src/payload.config";
import { importHistoricalActivity, rollbackHistoricalActivity } from "../src/activity/historical-import";

const args = process.argv.slice(2).filter(arg => arg !== "--");
const apply = args.includes("--apply");
const positional = args.filter(arg => arg !== "--apply");
if (positional.length !== 2 || !["import", "rollback"].includes(positional[0]!) || positional[1]!.startsWith("--")) {
  throw new Error("Usage: payload run scripts/import-historical-activity.ts import <private-manifest.json> [--apply] | rollback <batch> [--apply]");
}
if (process.env.BYLINE_DB_PUSH === "1") throw new Error("Use migrated database schema; do not run with BYLINE_DB_PUSH=1.");
const payload = await getPayload({ config });
try {
  const [operation, target] = positional as [string, string];
  const result = operation === "import"
    ? await importHistoricalActivity(payload, JSON.parse(await readFile(target, "utf8")), apply ? "apply" : "dry-run")
    : await rollbackHistoricalActivity(payload, target, apply);
  console.log(JSON.stringify(result, null, 2));
  if ("blocked" in result && result.blocked) process.exitCode = 1;
} finally {
  await payload.db.destroy?.();
}
