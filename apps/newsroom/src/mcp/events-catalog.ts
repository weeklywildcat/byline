import { z } from "zod";
import type { LoggedAction } from "../activity/catalog";

/** Only committed activity actions, never raw database changes or drafts. */
export const storyEvents = {
  "story-created": "A story was created.",
  "review-submitted": "A story was submitted for editorial review; successful routing is not confirmed.",
  "review-resubmitted": "A story was resubmitted for editorial review; successful routing is not confirmed.",
  "review-changes-requested": "Changes were requested on a story in review.",
  "review-approved": "A story's editorial review was approved.",
  "story-published": "A story went live.",
} as const satisfies Partial<Record<LoggedAction, string>>;

export type StoryEventName = keyof typeof storyEvents;
export function isStoryEvent(name: string): name is StoryEventName {
  return Object.hasOwn(storyEvents, name);
}

export const eventArguments = z.strictObject({ storyId: z.number().int().positive().max(2_147_483_647).optional() });

export const eventCatalog = Object.entries(storyEvents).map(([name, description]) => ({
  name, description: description + " Only stories the connected account can access in the newsroom; omit storyId for all authorized stories.",
  delivery: ["webhook"],
  inputSchema: { type: "object", properties: { storyId: { type: "integer", minimum: 1, maximum: 2_147_483_647 } }, additionalProperties: false },
  payloadSchema: { type: "object", properties: { storyId: { type: "integer" } }, required: ["storyId"], additionalProperties: false }
}));
