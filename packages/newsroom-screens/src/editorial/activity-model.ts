import type { ActivityEntry } from "../activity/activity-model";

/** A Story's activity, as `GET /byline/stories/:id/activity` returns it (docs/newsroom-activity.md). */
export type EditorialActivityPayload = {
  storyId?: number;
  activity?: ActivityEntry[];
};
