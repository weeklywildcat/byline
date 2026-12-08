import type { CollectionAfterChangeHook, CollectionBeforeChangeHook, PayloadRequest } from "payload";
import { COLLAB_WRITE, type CollabWriteContext } from "../collab/context";
import { relationChanged, relationId, relationIds } from "../access/user";
import { actAsScheduledJob, actorFor, attributionData, attributionFor } from "../activity/attribution";
import { inTransaction } from "../db/locks";
import { enqueueEvent } from "../mcp/event-outbox";
import { isStoryEvent, isProjectEvent } from "../mcp/events-catalog";
import { ACTIVITY_CATALOG, type LoggedAction } from "../activity/catalog";

/**
 * Writes the newsroom activity log (docs/newsroom-activity.md). Every row
 * goes through `recordActivity`, inside the request's transaction, so a
 * failed or rolled-back write leaves no activity, and an MCP retry that
 * replays its receipt (mcp/mutations.ts) records nothing twice.
 */

export type ActivityAction = LoggedAction;
export const activitySummary = (action: LoggedAction) => ACTIVITY_CATALOG[action].summary;

type Subject = "media" | "poll" | "data-project" | "reporting-note" | "reporting-file" | "task" | "milestone" | "decision";
export type ActivityInput = { action: LoggedAction; story?: unknown; project?: unknown; record?: unknown; recordKey?: string | null; subject?: Subject };

const positive = (value: unknown) => {
  const id = Number(relationId(value));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export async function recordActivity(req: PayloadRequest, input: ActivityInput) {
  if (req.context?.bylineImport === true) return;
  if (input.action.startsWith("legacy-")) throw new Error("Historical-only actions require the offline archive importer.");
  const story = positive(input.story);
  const project = positive(input.project);
  if (story === null && project === null && !input.subject) return;
  const { onBehalfOf } = attributionFor(req);
  const writeActivity = () => req.payload.create({
    collection: "story-activity",
    data: {
      story, project, action: input.action, recordId: positive(input.record), recordKey: input.recordKey?.slice(0, 64) ?? null,
      subject: input.subject ?? null, actor: actorFor(req), onBehalfOf, ...attributionData(req)
    } as never,
    req, depth: 0, overrideAccess: true
  });
  const resourceId = isStoryEvent(input.action) ? story : isProjectEvent(input.action) ? project : null;
  if (resourceId !== null && (isStoryEvent(input.action) || isProjectEvent(input.action))) {
    const name = input.action;
    await inTransaction(req, async () => {
      const activity = await writeActivity();
      await enqueueEvent(req, name, resourceId, activity.id, new Date(activity.createdAt));
    });
  } else await writeActivity();
}

export async function recordStoryActivity(req: PayloadRequest, story: unknown, action: LoggedAction, record?: unknown) {
  if (positive(story) === null) return;
  await recordActivity(req, { action, story, record });
}

/**
 * Payload's scheduled publish runs as the person who scheduled it. That is
 * Byline's work, not theirs: mark it so the publication reads as Byline's,
 * with the scheduler kept separately (docs/newsroom-activity.md#system-actions).
 */
async function detectScheduledJob(req: PayloadRequest, storyId: unknown) {
  const id = relationId(storyId);
  if (id === null || req.context?.bylineStoryDraftWrite === true || req.context?.bylineScheduledChecked === id) return;
  req.context.bylineScheduledChecked = id;
  const { docs } = await req.payload.db.find({
    collection: "payload-jobs", req, limit: 1, pagination: false,
    where: { and: [{ taskSlug: { equals: "schedulePublish" } }, { processing: { equals: true } }, { "input.doc.relationTo": { equals: "stories" } }, { "input.doc.value": { equals: String(id) } }] }
  });
  const job = docs[0] as { input?: { user?: { value?: unknown } | null } } | undefined;
  if (job) actAsScheduledJob(req, Number(relationId(job.input?.user?.value)) || null);
}

/** Stamps who saved this Story version and through what (`versionActor`, `versionOrigin`, `versionApplication`). */
export const stampStoryVersion: CollectionBeforeChangeHook = async ({ data, req, originalDoc, operation }) => {
  if (req.context?.bylineImport === true) {
    // Imported history has no known origin; never guess one.
    data.versionActor = Number(req.user?.id) || null;
    data.versionOrigin = null;
    data.versionApplication = { clientId: null, name: null, icon: null };
    return data;
  }
  if (operation === "update" && (data._status === "published" || data._status === "draft")) await detectScheduledJob(req, originalDoc?.id);
  const { origin, application } = attributionData(req);
  data.versionActor = actorFor(req);
  data.versionOrigin = origin;
  data.versionApplication = application;
  // A checkpoint of a shared draft names everyone who wrote since the last one; any other version, its one actor.
  const collab = req.context?.[COLLAB_WRITE] as CollabWriteContext | undefined;
  data.versionContributors = collab ? collab.contributors : data.versionActor ? [data.versionActor] : [];
  return data;
};

export const beforeStoryActivity: CollectionBeforeChangeHook = async ({ req, data, originalDoc, operation }) => {
  if (operation !== "update" || req.context?.bylineImport === true) return data;
  const id = originalDoc?.id;
  if (id != null && (data._status === "published" || data._status === "draft")) {
    const row = await req.payload.db.findOne({ collection: "stories", where: { id: { equals: id } }, req });
    req.context[`bylineActivityStatus:${id}`] = (row as { _status?: string } | null)?._status;
  }
  return data;
};

export const afterStoryActivity: CollectionAfterChangeHook = async ({ req, doc, operation, previousDoc }) => {
  if (req.context?.bylineImport === true) return doc;
  const key = `bylineActivityStatus:${doc.id}`;
  const before = req.context[key];
  delete req.context[key];
  if (operation === "create") await recordStoryActivity(req, doc.id, "story-created");
  if (doc.versionRestored) await recordStoryActivity(req, doc.id, "version-restored");
  if (operation === "update" && relationIds(doc.contributors).map(String).join(",") !== relationIds(previousDoc?.contributors).map(String).join(",")) {
    await recordStoryActivity(req, doc.id, "contributors-changed");
  }
  // Autosaves and restores to draft don't change the main document.
  if (operation === "create" || before != null) {
    const current = await req.payload.db.findOne({ collection: "stories", where: { id: { equals: doc.id } }, req });
    if ((current as { _status?: string } | null)?._status === "published" && before !== "published") {
      await recordStoryActivity(req, doc.id, "story-published");
      // Read (and cleared) by Distribution seeding later in this save (distribution/policy.ts).
      req.context[`bylineWentLive:${doc.id}`] = true;
    }
    if ((current as { _status?: string } | null)?._status === "draft" && before === "published") await recordStoryActivity(req, doc.id, "story-unpublished");
  }
  return doc;
};

const sameIds = (a: unknown, b: unknown) => relationIds(a).map(String).sort().join(",") === relationIds(b).map(String).sort().join(",");

type Kind = "plan" | "task" | "source" | "appointment" | "production";
export function activityFor(kind: Kind): CollectionAfterChangeHook {
  return async ({ doc, operation, previousDoc: previous, req }) => {
    if (req.context?.bylineImport === true) return doc;
    const create = operation === "create";
    // A Project's own task (no story) is the Project's activity. A newsroom task (neither) is personal and isn't logged.
    if (kind === "task" && !doc.story) {
      if (!doc.collection) return doc;
      const action: LoggedAction | null = create ? "project-task-created" : doc.state !== previous?.state ? (doc.state === "open" ? "project-task-reopened" : "project-task-completed") : null;
      if (action) await recordActivity(req, { action, project: doc.collection, record: doc.id, subject: "task" });
      return doc;
    }
    if (!doc.story) return doc;
    const actions: LoggedAction[] = [];
    if (kind === "plan" && !create) {
      if (doc.workflow !== previous?.workflow) actions.push("workflow-changed");
      if (relationChanged(doc.editor, previous?.editor)) actions.push("editor-changed");
    }
    if (kind === "task") {
      if (create) actions.push("task-created");
      else {
        if (doc.state !== previous?.state) actions.push(doc.state === "open" ? "task-reopened" : "task-completed");
        // A change of who holds the task (not clearing it): a staff assignment.
        if (!sameIds(doc.assignees, previous?.assignees) && relationIds(doc.assignees).length) actions.push("task-assigned");
      }
    }
    if (kind === "source") actions.push(create ? "source-added" : "source-updated");
    if (kind === "appointment") {
      if (create) actions.push("appointment-added");
      else if (doc.status === "completed" && previous?.status !== doc.status) actions.push("appointment-completed");
      else if (["scheduleMode", "startAt", "endAt", "windowStart", "windowEnd"].some((field) => doc[field] !== previous?.[field])) actions.push("appointment-updated");
    }
    if (kind === "production") {
      if (create) actions.push("production-added");
      else if (doc.status !== previous?.status) actions.push("production-changed");
    }
    for (const action of actions) await recordStoryActivity(req, doc.story, action, doc.id);
    return doc;
  };
}
