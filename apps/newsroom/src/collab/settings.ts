import { APIError, type PayloadRequest } from "payload";
import { atLeast } from "../access/user";
import { STORY_FLOW_GLOBAL } from "../globals/StoryFlow";
import type { ScreenContext } from "../newsroom/screen-models";
import { configuredMode, type CollaborationMode } from "./config";
import type { WritingTogether } from "./options";

/** The server setting if there is one, otherwise the newsroom's choice. Never saved means on. */
export async function writingTogether(req: PayloadRequest): Promise<WritingTogether> {
  const configured = configuredMode();
  if (configured) return { mode: configured, locked: true };
  const settings = await req.payload.findGlobal({ slug: STORY_FLOW_GLOBAL, depth: 0, req, overrideAccess: true });
  return { mode: settings.writingTogether ?? "on", locked: false };
}

export async function saveWritingTogether(ctx: ScreenContext, mode: unknown): Promise<WritingTogether> {
  if (!atLeast(ctx.user, "editor")) throw new APIError("Only editors choose how stories are written.", 403);
  if (mode !== "off" && mode !== "pilot" && mode !== "on") throw new APIError("Choose who writes together.", 400);
  if (configuredMode()) throw new APIError("This is set on the server with BYLINE_COLLABORATION.", 409);
  await ctx.req.payload.updateGlobal({ slug: STORY_FLOW_GLOBAL, data: { writingTogether: mode satisfies CollaborationMode }, depth: 0, req: ctx.req, overrideAccess: false });
  return { mode, locked: false };
}

/** Set by the collaboration process each time a browser gets through to it. */
export const REACHED_KEY = "byline-collab-reached";

/** Whether an app may start a shared draft: nobody's browser is there to check the connection first. */
export async function collaborationReached(req: PayloadRequest): Promise<boolean> {
  return configuredMode() !== null || Boolean(await req.payload.kv.get(REACHED_KEY));
}
