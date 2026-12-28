import { APIError, type Access, type CollectionBeforeChangeHook, type CollectionConfig } from "payload";
import { atLeast, editorsOnly, editorsOnlyField, newsroomUser, nobody, relationId, requestUser, signedIn } from "../access/user";
import { eventProducer } from "../mcp/event-producers";
import { DECISION_LABELS, OUTPUT_KINDS, OUTPUT_LABELS, PLAN_DECISIONS, PLAN_LIMITS } from "../forward-planning/model";

/**
 * Event plans (docs/newsroom-coordination.md#phase-2): the newsroom's private
 * decision about a real-world event: cover it or not, who leads, and what the
 * coverage produces. A plan points at a public school event (`events`, whose
 * title and time stay authoritative there) or carries its own title and time
 * for a private event. Private events never enter `events` and plans never
 * enter any public projection.
 *
 * Everyone in the newsroom reads plans (forward planning is shared). Editors
 * create, decide and delete; a plan's lead may change its notes and outputs.
 * Writes go through `/api/byline/event-plans/*` under a row lock.
 */
const updatePlan: Access = ({ req }) => {
  const user = requestUser(req);
  if (!user) return false;
  return atLeast(user, "editor") ? true : { lead: { equals: user.id } };
};

const shape: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  if (operation === "create") data.createdBy = requestUser(req)?.id ?? data.createdBy ?? null;
  const merged = { ...(originalDoc ?? {}), ...data } as Record<string, unknown>;
  const eventId = relationId(merged.event);
  if (eventId !== null) {
    // The event stays the authority for title and time; the plan only remembers what it last saw.
    const event = await req.payload.findByID({ collection: "events", id: eventId, depth: 0, overrideAccess: true, req }).catch(() => null);
    if (!event) throw new APIError("That event no longer exists.", 400);
    const linking = operation === "create" || relationId(originalDoc?.event) !== eventId;
    if (linking) Object.assign(data, { title: null, startAt: null, endAt: null, allDay: false, location: null, seenStartAt: event.startAt, seenStatus: event.eventStatus ?? "scheduled" });
    return data;
  }
  const title = typeof merged.title === "string" ? merged.title.trim() : "";
  if (!title) throw new APIError("Give the event a title.", 400);
  if (!merged.startAt) throw new APIError("Choose when the event starts.", 400);
  if (merged.endAt && Date.parse(String(merged.endAt)) < Date.parse(String(merged.startAt))) throw new APIError("The event can't end before it starts.", 400);
  data.title = title;
  data.seenStartAt = null;
  data.seenStatus = null;
  return data;
};

const editorField = { update: editorsOnlyField };

export const EventPlans: CollectionConfig = {
  slug: "event-plans",
  labels: { singular: "Event plan", plural: "Event plans" },
  admin: { group: "System", useAsTitle: "title", defaultColumns: ["title", "event", "decision", "lead"], hidden: ({ user }) => !atLeast(newsroomUser(user), "administrator") },
  lockDocuments: false,
  access: { read: signedIn, create: editorsOnly, update: updatePlan, delete: editorsOnly },
  hooks: { beforeChange: [shape], afterChange: [eventProducer("plan")] },
  fields: [
    // One plan per public event; private plans have none.
    { name: "event", type: "relationship", relationTo: "events", unique: true, index: true, access: editorField },
    { name: "title", type: "text", maxLength: PLAN_LIMITS.title, access: editorField },
    { name: "startAt", type: "date", index: true, admin: { date: { pickerAppearance: "dayAndTime" } }, access: editorField },
    { name: "endAt", type: "date", admin: { date: { pickerAppearance: "dayAndTime" } }, access: editorField },
    { name: "allDay", type: "checkbox", defaultValue: false, access: editorField },
    { name: "location", type: "text", maxLength: PLAN_LIMITS.location, access: editorField },
    { name: "decision", type: "select", required: true, defaultValue: "undecided", index: true, options: PLAN_DECISIONS.map((value) => ({ value, label: DECISION_LABELS[value] })), access: editorField },
    { name: "lead", type: "relationship", relationTo: "users", index: true, access: editorField },
    { name: "section", type: "relationship", relationTo: "sections", access: editorField },
    { name: "collection", label: "Project", type: "relationship", relationTo: "collections", index: true, access: editorField },
    { name: "notes", type: "textarea", maxLength: PLAN_LIMITS.notes },
    {
      name: "outputs",
      type: "array",
      maxRows: PLAN_LIMITS.outputs,
      fields: [
        { name: "kind", type: "select", required: true, defaultValue: "recap", options: OUTPUT_KINDS.map((value) => ({ value, label: OUTPUT_LABELS[value] })) },
        { name: "story", type: "relationship", relationTo: "stories" },
        { name: "note", type: "text", maxLength: PLAN_LIMITS.outputNote }
      ]
    },
    // What the plan last saw of its event, so a move or cancellation is flagged until an editor acknowledges it.
    { name: "seenStartAt", type: "date", admin: { readOnly: true }, access: editorField },
    { name: "seenStatus", type: "text", maxLength: 20, admin: { readOnly: true }, access: editorField },
    { name: "createdBy", type: "relationship", relationTo: "users", admin: { readOnly: true }, access: { create: () => false, update: () => false } }
  ]
};

/**
 * Private iCalendar feeds: one revocable token per person. Only a SHA-256 of
 * the token is stored; the address is shown once when it is made. Nothing
 * reads or writes these through the REST API.
 */
export const CalendarFeeds: CollectionConfig = {
  slug: "calendar-feeds",
  labels: { singular: "Calendar feed", plural: "Calendar feeds" },
  admin: { group: "System", hidden: true },
  lockDocuments: false,
  access: { read: nobody, create: nobody, update: nobody, delete: nobody },
  fields: [
    { name: "user", type: "relationship", relationTo: "users", required: true, unique: true, index: true },
    { name: "tokenHash", type: "text", required: true, unique: true, index: true },
    { name: "lastUsedAt", type: "date" }
  ]
};
