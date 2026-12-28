import type { GlobalConfig } from "payload";
import { atLeast, editorsOnly, newsroomUser } from "../access/user";
import { WRITING_TOGETHER_OPTIONS } from "../collab/options";
import { STORY_FLOW_OPTIONS } from "../domain/story-flow";

/**
 * How Stories move in this newsroom (docs/story-lifecycle.md#flow): the guided
 * workflow, or writers moving their own Stories. Editors change it on the
 * Review workflows screen; the engine reads it with `storyFlow(req)`.
 */
export const STORY_FLOW_GLOBAL = "story-flow";

export const StoryFlowSettings: GlobalConfig = {
  slug: STORY_FLOW_GLOBAL,
  label: "Story flow",
  admin: { group: "System", hidden: ({ user }) => !atLeast(newsroomUser(user), "administrator") },
  access: { read: editorsOnly, update: editorsOnly },
  fields: [{ name: "mode", type: "select", required: true, defaultValue: "guided", options: [...STORY_FLOW_OPTIONS] }, { name: "writingTogether", type: "select", required: true, defaultValue: "on", options: [...WRITING_TOGETHER_OPTIONS] }]
};
