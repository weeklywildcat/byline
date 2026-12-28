import { eq, sql } from "drizzle-orm";
import { APIError, type CollectionAfterChangeHook, type PayloadRequest } from "payload";
import { scopeManages, storyScope } from "../access/story-context";
import { sameId } from "../access/user";
import { actorFor, attributionData } from "../activity/attribution";
import { collabDb, type Drizzle } from "../collab/db";
import { inTransaction, lockRow } from "../db/locks";
import type { ScreenContext } from "../newsroom/screen-models";
import { recordStoryActivity } from "../newsroom/story-activity";
import { checkpointStory } from "../collab/document";
import { storyCheckpoints } from "./db";

/**
 * Named versions, and which versions are kept
 * (docs/collaborative-writing.md#versions). Payload keeps the versions; a
 * name only points at one. Ordinary saves beyond the newest 200 are pruned as
 * before, but never a version someone named, sent for review, published, or
 * started an alternative draft from.
 */

export const VERSIONS_KEPT = 200;

export async function storyCheckpointNames(req: PayloadRequest, storyId: number) {
  const db = await collabDb(req.payload, req);
  return db.select().from(storyCheckpoints).where(eq(storyCheckpoints.storyId, storyId));
}

/** Keep this version and call it something. The same version named again is renamed. */
export async function keepVersion(req: PayloadRequest, storyId: number, versionId: number, name: string, options: { rename?: boolean } = {}) {
  const db = await collabDb(req.payload, req);
  const values = { storyId, versionId, name: name.slice(0, 120), createdBy: actorFor(req), ...attributionData(req) as { origin: "direct" } };
  const insert = db.insert(storyCheckpoints).values(values);
  if (options.rename) await insert.onConflictDoUpdate({ target: storyCheckpoints.versionId, set: { name: values.name } });
  else await insert.onConflictDoNothing();
}

/** Name the draft as it is now, or an earlier version. An empty name takes it away. */
export async function nameVersion(ctx: ScreenContext, storyId: number, input: { version?: unknown; name?: unknown }) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length > 120) throw new APIError("Keep the name under 120 characters.", 400);
  if (!scopeManages(await storyScope(ctx.req), storyId)) throw new APIError("Only people who can edit this story can name its versions.", 403);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    let version = Number(input.version);
    if (!Number.isSafeInteger(version) || version <= 0) {
      await checkpointStory(ctx.req, storyId);
      version = await sealedVersion(ctx.req, storyId);
    }
    const row = await ctx.req.payload.findVersionByID({ collection: "stories", id: String(version), depth: 0, req: ctx.req, overrideAccess: false, select: { parent: true } as never }) as { parent?: unknown };
    if (!sameId(row.parent, storyId)) throw new APIError("This version does not belong to this story.", 404);
    const db = await collabDb(ctx.req.payload, ctx.req);
    if (!name) {
      if (!input.version) throw new APIError("Name this version.", 400);
      await db.delete(storyCheckpoints).where(eq(storyCheckpoints.versionId, version));
    } else {
      await keepVersion(ctx.req, storyId, version, name, { rename: true });
      await recordStoryActivity(ctx.req, storyId, "version-named", version);
    }
    return { version, name: name || null };
  });
}

/** A version of its own for the draft as it is: later autosaves never write over it. */
export async function sealedVersion(req: PayloadRequest, storyId: number): Promise<number> {
  await req.payload.update({ collection: "stories", id: storyId, draft: true, data: {}, depth: 0, req, overrideAccess: true, overrideLock: true });
  const { docs } = await req.payload.findVersions({ collection: "stories", where: { parent: { equals: storyId } }, sort: ["-updatedAt", "-id"], limit: 1, depth: 0, select: { autosave: true }, overrideAccess: true, req });
  if (!docs[0]) throw new APIError("Byline couldn't save a version of this story.", 409);
  return Number(docs[0].id);
}

/** Prune ordinary versions past the newest VERSIONS_KEPT, keeping every one something depends on. */
export async function pruneVersions(db: Drizzle, storyId: number): Promise<number> {
  const result = await db.execute(sql`
    delete from "_stories_v" v where v."parent_id" = ${storyId}
      and v."id" not in (select "id" from "_stories_v" where "parent_id" = ${storyId} order by "updated_at" desc, "id" desc limit ${VERSIONS_KEPT})
      and v."id" not in (select "id" from "_stories_v" where "parent_id" = ${storyId} and "version__status" = 'published' order by "updated_at" desc, "id" desc limit 20)
      and not exists (select 1 from "byline_story_checkpoints" c where c."version_id" = v."id")
      and not exists (select 1 from "byline_story_alternatives" a where a."base_version" = v."id")
      and not exists (select 1 from "review_runs" r where r."story_id" = ${storyId} and (r."submitted_version" = v."id"::text or r."decisions" @> jsonb_build_array(jsonb_build_object('version', v."id"::text))))
  `);
  return result.rowCount ?? 0;
}

export const pruneStoryVersions: CollectionAfterChangeHook = async ({ doc, req, operation }) => {
  if (operation === "update" && req.context.bylineImport !== true) await pruneVersions(await collabDb(req.payload, req), Number(doc.id));
  return doc;
};
