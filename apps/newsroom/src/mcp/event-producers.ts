import { randomUUID } from "node:crypto";
import type { CollectionAfterChangeHook, CollectionBeforeChangeHook, PayloadRequest } from "payload";
import { relationChanged, relationIds } from "../access/user";
import { inTransaction } from "../db/locks";
import { mcpConfig } from "./config";
import { enqueueEvent } from "./event-outbox";
import type { Event } from "../payload-types";
import type { EventName } from "./events-catalog";

type RecordData = Record<string, unknown>;
type Kind = "task" | "appointment" | "production" | "meeting" | "plan" | "project";
const changed = (doc: RecordData, previous: RecordData, fields: string[]) => fields.some((field) => (doc[field] ?? null) !== (previous[field] ?? null));
const ids = (value: unknown) => [...new Set(relationIds(value).map(String))].sort().join(",");
const hasText = (value: unknown) => typeof value === "string" && value.trim().length > 0;

/** Pure transition selection, using native record state (not a parallel workflow).
 * A creation can also be an assignment. A no-op save never emits an update. */
export function nativeEventNames(kind: Kind, doc: RecordData, previous: RecordData | null): EventName[] {
  const events: EventName[] = [];
  const currentAssignees = ids(doc.assignees);
  const assigned = !!currentAssignees && (!previous || currentAssignees !== ids(previous.assignees));
  switch (kind) {
    case "task":
      if (!previous) events.push("task-created");
      else if (doc.state !== previous.state) {
        if (doc.state === "completed") events.push("task-completed");
        else if (doc.state === "open") events.push("task-reopened");
      }
      if (assigned) events.push("task-assigned");
      if (hasText(doc.blockedReason) && !hasText(previous?.blockedReason)) events.push("task-blocked");
      else if (hasText(previous?.blockedReason) && !hasText(doc.blockedReason)) events.push("task-unblocked");
      break;
    case "appointment":
      if (!previous) events.push("appointment-added");
      else {
        if (doc.status === "completed" && previous.status !== "completed") events.push("appointment-completed");
        if (changed(doc, previous, ["scheduleMode", "startAt", "endAt", "windowStart", "windowEnd"])) events.push("appointment-updated");
      }
      if (assigned) events.push("appointment-assigned");
      break;
    case "production":
      if (!previous) events.push("production-added");
      else if (doc.status !== previous.status) events.push("production-changed");
      if (assigned) events.push("production-assigned");
      break;
    case "meeting":
      if (!previous) events.push("meeting-created");
      else {
        if (changed(doc, previous, ["startAt", "endAt"])) events.push("meeting-rescheduled");
        if (doc.status !== previous.status) {
          if (doc.status === "held") events.push("meeting-held");
          if (doc.status === "cancelled") events.push("meeting-cancelled");
        }
      }
      if (Array.isArray(doc.decisions) && doc.decisions.length > (Array.isArray(previous?.decisions) ? previous.decisions.length : 0)) events.push("meeting-decision-recorded");
      break;
    case "plan":
      if (!previous) events.push("coverage-plan-created");
      else {
        if (doc.decision !== previous.decision) events.push("coverage-decision-changed");
        if (relationChanged(doc.lead, previous.lead)) events.push("coverage-lead-changed");
        if (!doc.event && changed(doc, previous, ["startAt", "endAt", "allDay"])) events.push("coverage-plan-rescheduled");
      }
      break;
    case "project":
      // Creation/milestones/decisions already emit through recordActivity.
      if (previous && doc.status !== previous.status) events.push("project-status-changed");
      if (previous && (relationChanged(doc.lead, previous.lead) || ids(doc.members) !== ids(previous.members))) events.push("project-team-changed");
      break;
  }
  return events;
}

export async function emitNativeEvents(req: PayloadRequest, events: EventName[], resourceId: number, occurredAt: Date, assigned?: { current: number[]; added: number[] }) {
  if (req.context?.bylineImport === true || !events.length || !mcpConfig()?.clients.some((client) => client.allowEvents)) return;
  // These native mutations have no matching activity-log row for the event
  // (e.g. a personal task). This is only an outbox, not another activity log.
  await inTransaction(req, async () => {
    for (const name of events) await enqueueEvent(req, name, resourceId, randomUUID(), occurredAt, name.endsWith("-assigned") ? assigned?.added : assigned?.current);
  });
}

export function eventProducer(kind: Kind): CollectionAfterChangeHook {
  return async ({ req, doc, previousDoc, operation }) => {
    if (req.context?.bylineImport === true) return doc;
    const previous = operation === "create" ? null : previousDoc;
    const events = nativeEventNames(kind, doc, previous);
    const current = relationIds(doc.assignees).map(Number);
    const earlier = new Set(relationIds(previous?.assignees).map(Number));
    await emitNativeEvents(req, events, Number(doc.id), new Date(doc.updatedAt), { current, added: current.filter((id) => !earlier.has(id)) });
    return doc;
  };
}


/** Linked public events own their times. Inspect the committed main row, not
 * autosaved draft versions, exactly as Story publication activity does. */
const publicKey = (id: number) => `bylineMcpPublicEvent:${id}`;
type EventState = Pick<Event, "_status" | "startAt" | "endAt" | "allDay" | "eventStatus">;
export const beforeCoverageEventChange: CollectionBeforeChangeHook = async ({ req, data, originalDoc, operation }) => {
  if (operation !== "update" || req.context?.bylineImport === true || !mcpConfig()?.clients.some((client) => client.allowEvents)) return data;
  const id = Number(originalDoc?.id);
  if (id > 0) req.context[publicKey(id)] = await req.payload.db.findOne({ collection: "events", where: { id: { equals: id } }, req });
  return data;
};

export const afterCoverageEventChange: CollectionAfterChangeHook = async ({ req, doc }) => {
  const key = publicKey(Number(doc.id));
  const before = req.context[key] as EventState | null | undefined;
  delete req.context[key];
  if (!before || req.context?.bylineImport === true) return doc;
  const after = await req.payload.db.findOne({ collection: "events", where: { id: { equals: doc.id } }, req }) as EventState | null;
  // Private drafts and unrelated edits cannot generate a planning update.
  if (before._status !== "published" || after?._status !== "published" ||
      !changed(after, before, ["startAt", "endAt", "allDay", "eventStatus"])) return doc;
  const plans = await req.payload.find({ collection: "event-plans", where: { event: { equals: doc.id } }, depth: 0, limit: 1,
    select: { updatedAt: true }, overrideAccess: true, req });
  for (const plan of plans.docs) await emitNativeEvents(req, ["coverage-event-changed"], plan.id, new Date());
  return doc;
};
