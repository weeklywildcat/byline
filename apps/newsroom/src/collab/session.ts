import { APIError } from "payload";
import { inTransaction, lockRow } from "../db/locks";
import type { ScreenContext } from "../newsroom/screen-models";
import { collabRoleFor } from "./access";
import { collaborationUrl, type CollaborationMode } from "./config";
import { writingTogether } from "./settings";
import { activeDocument, collabDb, retireDocument } from "./db";
import { canCollaborate, checkpointStory, openStoryDocument } from "./document";
import type { CollabRole } from "./protocol";
import type { Story } from "../payload-types";

/**
 * The Story screen's view of collaborative writing: whether this Story is
 * written together, the browser's role, and where to connect. Opening it as a
 * writer seeds the shared draft from the latest Payload draft (once).
 */
export type CollabSession =
  | { enabled: false; available: boolean; canToggle: boolean }
  | { enabled: true; available: true; canToggle: boolean; role: CollabRole; url: string; documentId: number; generation: string };

async function planFor(ctx: ScreenContext, storyId: number) {
  const { docs } = await ctx.req.payload.find({ collection: "story-plans", where: { story: { equals: storyId } }, depth: 0, limit: 1, overrideAccess: true, req: ctx.req, select: { collaborative: true } as never });
  return docs[0] as { id: number; collaborative?: boolean | null } | undefined;
}

async function storyFor(ctx: ScreenContext, storyId: number) {
  return await ctx.req.payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true, req: ctx.req, select: { contentFormat: true, deletedAt: true } as never, trash: true }) as Pick<Story, "contentFormat"> & { deletedAt?: string | null };
}

function wanted(mode: CollaborationMode, plan: { collaborative?: boolean | null } | undefined) {
  return mode === "on" || (mode === "pilot" && plan?.collaborative === true);
}

/** `reachable`: the browser got through to the collaboration process, so a new shared draft won't strand it. */
export async function collabSession(ctx: ScreenContext, storyId: number, reachable = true): Promise<CollabSession> {
  const role = await collabRoleFor(ctx.req, storyId);
  if (!role) {
    // Everyone may read a published story; its shared rewrite is another matter.
    const readable = await ctx.req.payload.findByID({ collection: "stories", id: storyId, depth: 0, overrideAccess: false, disableErrors: true, req: ctx.req, select: { headline: true } });
    if (readable) return { enabled: false, available: false, canToggle: false };
    throw new APIError("You don't have access to this story.", 403);
  }
  const { mode } = await writingTogether(ctx.req);
  const [plan, story] = await Promise.all([planFor(ctx, storyId), storyFor(ctx, storyId)]);
  const available = mode !== "off" && canCollaborate(story);
  const db = await collabDb(ctx.req.payload, ctx.req);
  // A document left active (collaboration turned off for the newsroom mid-session) is still served until it is retired.
  let row = await activeDocument(db, storyId, "main");
  if (!row && reachable && available && wanted(mode, plan) && role === "write") row = await openStoryDocument(ctx.req, storyId, "main");
  // Without a connection nobody can start sharing, but a Story already shared can still be turned back.
  const canToggle = role === "write" && mode === "pilot" && canCollaborate(story) && (reachable || Boolean(row));
  if (!row) return { enabled: false, available, canToggle };
  return { enabled: true, available: true, canToggle, role, url: collaborationUrl(), documentId: row.id, generation: row.generation };
}

/**
 * Turn writing together on or off for one Story (pilot). Turning it off saves
 * the shared draft into a Payload draft first, then retires it, in one
 * transaction: nothing synchronized is lost.
 */
export async function setCollaboration(ctx: ScreenContext, storyId: number, enabled: boolean): Promise<CollabSession> {
  if ((await collabRoleFor(ctx.req, storyId)) !== "write") throw new APIError("Only people who can edit this story can change how it's written.", 403);
  const { mode } = await writingTogether(ctx.req);
  if (enabled && mode !== "pilot") throw new APIError(mode === "on" ? "Every story is written together in this newsroom." : "Writing together isn't turned on for this newsroom.", 409);
  const plan = await planFor(ctx, storyId);
  if (!plan) throw new APIError("This story has no plan yet.", 409);
  await inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    if (!enabled) {
      await checkpointStory(ctx.req, storyId);
      const db = await collabDb(ctx.req.payload, ctx.req);
      // The checkpoint above still holds the document's lock, so nothing can be acknowledged between saving and retiring.
      const row = await activeDocument(db, storyId, "main", { lock: true });
      if (row) await retireDocument(db, row.id, "disabled");
    }
    await ctx.req.payload.update({ collection: "story-plans", id: plan.id, data: { collaborative: enabled } as never, depth: 0, overrideAccess: true, req: ctx.req });
  });
  return collabSession(ctx, storyId);
}

/** Save the shared draft now (the fence), for actions that must see exactly what has been saved. */
export async function saveCollaborativeDraft(ctx: ScreenContext, storyId: number) {
  if ((await collabRoleFor(ctx.req, storyId)) !== "write") throw new APIError("You can't save this story.", 403);
  const result = await checkpointStory(ctx.req, storyId);
  return { saved: true, version: result?.version ?? null, seq: result?.seq ?? null };
}
