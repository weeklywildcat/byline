import { APIError, type PayloadRequest } from "payload";
import { atLeast } from "../access/user";
import { isStoryFlow, type StoryFlow } from "../domain/story-flow";
import { STORY_FLOW_GLOBAL } from "../globals/StoryFlow";
import type { ScreenContext } from "./screen-models";

/** The newsroom's story flow. Never saved yet means guided. Reads as the system: it decides what everyone may do. */
export async function storyFlow(req: PayloadRequest): Promise<StoryFlow> {
  const settings = await req.payload.findGlobal({ slug: STORY_FLOW_GLOBAL, depth: 0, req, overrideAccess: true });
  return isStoryFlow(settings.mode) ? settings.mode : "guided";
}

/** Editors choose the flow. Stories stay where they are, and a review already open finishes the steps it started with. */
export async function saveStoryFlow(ctx: ScreenContext, mode: unknown): Promise<{ mode: StoryFlow }> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors choose how stories move.", 403);
  if (!isStoryFlow(mode)) throw new APIError("Choose how stories move.", 400);
  await ctx.req.payload.updateGlobal({ slug: STORY_FLOW_GLOBAL, data: { mode }, depth: 0, req: ctx.req, overrideAccess: false });
  return { mode };
}
