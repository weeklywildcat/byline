import type { ActivityCategory } from "@byline/newsroom-screens/activity/activity-model";

/**
 * Every newsroom activity, what it is about, and how it reads
 * (docs/newsroom-activity.md#event-coverage).
 *
 * `text` follows the actor's name ("Gibson Bell submitted {subject} for
 * review"); `plural`, where present, is how a burst of the same action on the
 * same subject reads when the feed groups it. `summary` is the short label the
 * Story workspace has always shown. Reporting actions name material that may
 * be confidential: they are checked against the material itself before anyone
 * sees them and never count as contributions.
 */
type Entry = { category: ActivityCategory; summary: string; text: string; plural?: string; reporting?: "reporting-files" | "reporting-transcripts" | "transcript-selections" | "material" };

const story = {
  "story-created": { category: "stories", summary: "Created the story", text: "created {subject}" },
  "legacy-story-revised": { category: "stories", summary: "Archived WordPress revision", text: "saved a revision of {subject}", plural: "saved {count} revisions of {subject}" },
  "legacy-deadline-changed": { category: "stories", summary: "Changed the deadline", text: "changed the deadline for {subject}" },
  "legacy-assignment-changed": { category: "projects", summary: "Changed an assignment", text: "changed an assignment on {subject}" },
  "legacy-coverage-added": { category: "projects", summary: "Added coverage", text: "added coverage to {subject}" },
  "legacy-coverage-removed": { category: "projects", summary: "Removed coverage", text: "removed coverage from {subject}" },
  "story-edited": { category: "stories", summary: "Edited the story", text: "updated {subject}", plural: "made {count} edits to {subject}" },
  "workflow-changed": { category: "stories", summary: "Changed the stage", text: "moved {subject} to another stage" },
  "editor-changed": { category: "stories", summary: "Changed the assigned editor", text: "changed the editor of {subject}" },
  "contributors-changed": { category: "stories", summary: "Changed the byline", text: "changed the byline on {subject}" },
  "version-restored": { category: "stories", summary: "Restored a version", text: "restored an earlier version of {subject}" },
  "url-changed": { category: "stories", summary: "Changed the public URL", text: "changed the public address of {subject}" },
  "task-created": { category: "projects", summary: "Added a task", text: "added a task to {subject}", plural: "added {count} tasks to {subject}" },
  "task-completed": { category: "projects", summary: "Completed a task", text: "completed a task on {subject}", plural: "completed {count} tasks on {subject}" },
  "task-reopened": { category: "projects", summary: "Reopened a task", text: "reopened a task on {subject}" },
  "task-assigned": { category: "projects", summary: "Assigned a task", text: "assigned a task on {subject}", plural: "assigned {count} tasks on {subject}" },
  "source-added": { category: "reporting", summary: "Added a source", text: "added a source to {subject}", plural: "added {count} sources to {subject}" },
  "source-updated": { category: "reporting", summary: "Updated a source", text: "updated a source on {subject}" },
  "appointment-added": { category: "reporting", summary: "Added an appointment", text: "added an appointment to {subject}" },
  "appointment-updated": { category: "reporting", summary: "Updated an appointment", text: "rescheduled an appointment for {subject}" },
  "appointment-completed": { category: "reporting", summary: "Completed an appointment", text: "completed an appointment for {subject}" },
  "production-added": { category: "media", summary: "Added a production assignment", text: "added a photo or production assignment to {subject}" },
  "production-changed": { category: "media", summary: "Changed a production assignment's status", text: "updated a production assignment on {subject}", plural: "updated {count} production assignments on {subject}" },
  "publication-scheduled": { category: "publishing", summary: "Scheduled publication", text: "scheduled {subject} to publish" },
  "publication-rescheduled": { category: "publishing", summary: "Rescheduled publication", text: "rescheduled {subject}" },
  "publication-cancelled": { category: "publishing", summary: "Cancelled scheduled publication", text: "cancelled the scheduled publication of {subject}" },
  "story-published": { category: "publishing", summary: "Published the story", text: "published {subject}" },
  "story-unpublished": { category: "publishing", summary: "Unpublished the story", text: "unpublished {subject}" },
  "correction-added": { category: "publishing", summary: "Added a public notice", text: "added a correction to {subject}" },
  "correction-updated": { category: "publishing", summary: "Edited a public notice", text: "edited a correction on {subject}" },
  "correction-removed": { category: "publishing", summary: "Removed a public notice", text: "removed a correction from {subject}" },
  "homepage-featured": { category: "publishing", summary: "Proposed featuring on the homepage", text: "placed {subject} on the front page" },
  "recording-captured": { category: "reporting", summary: "Captured a recording", text: "recorded audio for {subject}", reporting: "reporting-files" },
  "file-captured": { category: "reporting", summary: "Added a reporting file", text: "added a reporting file to {subject}", reporting: "reporting-files" },
  "transcript-completed": { category: "reporting", summary: "Transcript completed", text: "finished a transcript for {subject}", reporting: "reporting-transcripts" },
  "transcript-imported": { category: "reporting", summary: "Imported a transcript", text: "imported a transcript for {subject}", reporting: "reporting-transcripts" },
  "quote-verified": { category: "reporting", summary: "Verified a quote", text: "verified a quote for {subject}", reporting: "transcript-selections" },
  "off-record-override": { category: "reporting", summary: "Approved public use of off-the-record words", text: "approved public use of off-the-record words in {subject}", reporting: "transcript-selections" },
  "material-made-confidential": { category: "reporting", summary: "Made reporting material confidential", text: "made reporting material on {subject} confidential", reporting: "material" },
  "material-made-normal": { category: "reporting", summary: "Made reporting material visible to the story team", text: "shared reporting material on {subject} with the story team", reporting: "material" },
  "live-submitted": { category: "publishing", summary: "Sent a live update to the desk", text: "sent a live update on {subject} to the desk" },
  "live-published-from-field": { category: "publishing", summary: "Posted a live update from the field", text: "posted a live update on {subject} from the field", plural: "posted {count} live updates on {subject} from the field" },
  "live-queued-sent": { category: "publishing", summary: "Sent a queued live update", text: "sent a queued live update on {subject}" },
  "live-publishers-changed": { category: "publishing", summary: "Changed who may publish live updates", text: "changed who may post live updates on {subject}" },
  "live-published": { category: "publishing", summary: "Published a live update", text: "posted a live update on {subject}", plural: "posted {count} live updates on {subject}" },
  "live-mode-changed": { category: "publishing", summary: "Changed the story mode", text: "changed the story mode of {subject}" },
  "live-coverage-started": { category: "publishing", summary: "Started live coverage", text: "started live coverage of {subject}" },
  "live-coverage-resumed": { category: "publishing", summary: "Resumed live coverage", text: "resumed live coverage of {subject}" },
  "live-coverage-ended": { category: "publishing", summary: "Ended live coverage", text: "ended live coverage of {subject}" },
  "review-submitted": { category: "review", summary: "Submitted for review", text: "submitted {subject} for review" },
  "review-resubmitted": { category: "review", summary: "Resubmitted for review", text: "resubmitted {subject} for review" },
  "review-claimed": { category: "review", summary: "Took the review", text: "took the review of {subject}" },
  "review-changes-requested": { category: "review", summary: "Requested changes", text: "requested changes on {subject}" },
  "review-step-approved": { category: "review", summary: "Approved and sent up", text: "approved {subject} and sent it on" },
  "review-approved": { category: "review", summary: "Approved: review complete", text: "approved {subject}" },
  "review-stale": { category: "review", summary: "An approval no longer applies after changes", text: "changed {subject} after approval, so the approval no longer applies" },
  "review-reassigned": { category: "review", summary: "Reassigned the review", text: "reassigned the review of {subject}" },
  "review-override": { category: "review", summary: "Overrode the review", text: "overrode the review of {subject}" },
  "review-routing-failed": { category: "review", summary: "Couldn't route the review", text: "couldn't route {subject} for review" },
  "review-cancelled": { category: "review", summary: "Withdrew the review", text: "withdrew {subject} from review" },
  "suggestions-made": { category: "stories", summary: "Suggested changes", text: "suggested changes to {subject}", plural: "suggested changes to {subject}" },
  "suggestions-accepted": { category: "stories", summary: "Accepted suggested changes", text: "accepted suggested changes to {subject}", plural: "accepted suggested changes to {subject}" },
  "suggestions-rejected": { category: "stories", summary: "Turned down suggested changes", text: "turned down suggested changes to {subject}", plural: "turned down suggested changes to {subject}" },
  "conflict-resolved": { category: "stories", summary: "Settled a conflicting change", text: "settled a conflicting change in {subject}", plural: "settled {count} conflicting changes in {subject}" },
  "version-named": { category: "stories", summary: "Named a version", text: "named a version of {subject}" },
  "passage-restored": { category: "stories", summary: "Restored a passage", text: "restored an earlier passage of {subject}", plural: "restored {count} earlier passages of {subject}" },
  "alternative-created": { category: "stories", summary: "Started an alternative draft", text: "started an alternative draft of {subject}" },
  "alternative-submitted": { category: "stories", summary: "Proposed an alternative draft", text: "proposed an alternative draft of {subject}" },
  "alternative-merged": { category: "stories", summary: "Merged an alternative draft", text: "merged an alternative draft into {subject}" },
  "comment-added": { category: "review", summary: "Commented", text: "commented on {subject}", plural: "left {count} comments on {subject}" },
  "distribution-assigned": { category: "publishing", summary: "Assigned distribution", text: "assigned distribution for {subject}" },
  "distribution-ready": { category: "publishing", summary: "Marked distribution ready", text: "marked distribution ready for {subject}" },
  "distribution-posted": { category: "publishing", summary: "Recorded a distribution as posted", text: "shared {subject} on a channel", plural: "shared {subject} on {count} channels" },
  "distribution-failed": { category: "publishing", summary: "Distribution failed", text: "recorded a failed distribution of {subject}" },
  "distribution-skipped": { category: "publishing", summary: "Skipped a distribution", text: "skipped a distribution of {subject}" }
} as const satisfies Record<string, Entry>;

const newsroom = {
  "project-created": { category: "projects", summary: "Created the project", text: "created the project {subject}" },
  "project-task-created": { category: "projects", summary: "Added a task", text: "added a task to {subject}", plural: "added {count} tasks to {subject}" },
  "project-task-completed": { category: "projects", summary: "Completed a task", text: "completed a task in {subject}", plural: "completed {count} tasks in {subject}" },
  "project-task-reopened": { category: "projects", summary: "Reopened a task", text: "reopened a task in {subject}" },
  "milestone-reached": { category: "projects", summary: "Reached a milestone", text: "completed a milestone in {subject}" },
  "decision-recorded": { category: "projects", summary: "Recorded a decision", text: "recorded a decision in {subject}" },
  "media-uploaded": { category: "media", summary: "Uploaded media", text: "uploaded {subject}", plural: "uploaded {count} {things}" },
  "media-updated": { category: "media", summary: "Updated media details", text: "updated the details of {subject}", plural: "updated the details of {count} {things}" },
  "poll-created": { category: "data", summary: "Created a poll", text: "created the poll {subject}" },
  "poll-published": { category: "data", summary: "Published a poll", text: "published the poll {subject}" },
  "data-project-created": { category: "data", summary: "Created a data project", text: "created the data project {subject}" },
  "data-project-published": { category: "data", summary: "Published a data project", text: "published the data project {subject}" }
} as const satisfies Record<string, Entry>;

export const ACTIVITY_CATALOG: Record<ActivityAction, Entry> = { ...story, ...newsroom };
export type ActivityAction = keyof typeof story | keyof typeof newsroom;
/** Stored in the log; `story-edited` is read from the Story's own versions and never stored. */
export type LoggedAction = Exclude<ActivityAction, "story-edited">;
export const LOGGED_ACTIONS = (Object.keys(ACTIVITY_CATALOG) as ActivityAction[]).filter((action): action is LoggedAction => action !== "story-edited");

/** Actions about a story's private reporting material. */
export const REPORTING_ACTIONS = LOGGED_ACTIONS.filter((action) => ACTIVITY_CATALOG[action].reporting);

/** Actions with no story, readable by anyone who can open the newsroom: their records are readable to every account. */
export const OPEN_ACTIONS: LoggedAction[] = ["media-uploaded", "media-updated", "data-project-created", "data-project-published"];
/** Project actions anyone may read (Projects, their milestones and decisions are readable by every account). Project tasks keep their narrower access. */
export const OPEN_PROJECT_ACTIONS: LoggedAction[] = ["project-created", "milestone-reached", "decision-recorded"];
/** Poll actions: only those who manage polls. */
export const POLL_ACTIONS: LoggedAction[] = ["poll-created", "poll-published"];

export function actionsIn(category: ActivityCategory): ActivityAction[] {
  return (Object.keys(ACTIVITY_CATALOG) as ActivityAction[]).filter((action) => ACTIVITY_CATALOG[action].category === category);
}

export const isActivityAction = (value: unknown): value is ActivityAction => typeof value === "string" && Object.hasOwn(ACTIVITY_CATALOG, value);
