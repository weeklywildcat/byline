import { DEFAULT_WORKFLOW_STEPS, type ReviewWorkflowDef } from "./newsroom-roles";

/**
 * How Stories move (docs/story-lifecycle.md#flow).
 *
 * - `guided`: an editor accepts each pitch, and review follows the newsroom's
 *   review workflows.
 * - `open`: the people on a Story move it themselves, from any stage to any
 *   other, and mark it as needing review whenever it is done. One editor
 *   reviews it. Ready stays an editor's decision.
 */
export const STORY_FLOWS = ["guided", "open"] as const;
export type StoryFlow = (typeof STORY_FLOWS)[number];

export const STORY_FLOW_OPTIONS = [
  { value: "guided", label: "Guided workflow" },
  { value: "open", label: "Writers move their own stories" }
] as const satisfies ReadonlyArray<{ value: StoryFlow; label: string }>;

export function isStoryFlow(value: unknown): value is StoryFlow {
  return (STORY_FLOWS as readonly unknown[]).includes(value);
}

/** Open flow's review: the Story's editor, or any editor when it has none. It needs no setup, so it is built in. */
export const OPEN_FLOW_REVIEW: ReviewWorkflowDef = {
  id: 0,
  name: "Editor review",
  isDefault: false,
  archived: false,
  appliesTo: { sections: [], formats: [] },
  steps: DEFAULT_WORKFLOW_STEPS
};
