import { APIError, type Access, type CollectionBeforeChangeHook, type CollectionConfig } from "payload";
import { atLeast, editorsOnly, editorsOnlyField, newsroomUser, relationIds, requestUser, signedIn } from "../access/user";
import { LIMITS } from "../domain/vocabulary";
import { eventProducer } from "../mcp/event-producers";
import { appendDecisions } from "./Collections";

/**
 * Meetings (docs/newsroom-coordination.md#phase-3): the newsroom's budget and
 * planning meetings. Private to the newsroom, never projected publicly.
 *
 * A meeting owns its time, attendees, notes and an append-only decision log.
 * Its agenda is not stored: it is read live (src/meetings/server.ts) from
 * pitches, coverage decisions, overdue and blocked work and Project
 * milestones. Action items are ordinary `tasks` with `meeting` set, so they
 * show in Assignments and Home with no copies, and open ones carry forward to
 * the next meeting in the same series because that agenda reads them again.
 *
 * Editors schedule and change meetings; attendees keep the notes and record
 * decisions; everyone in the newsroom can read them.
 */

export const MEETING_STATUSES = ["scheduled", "held", "cancelled"] as const;
export type MeetingStatus = (typeof MEETING_STATUSES)[number];
export const MEETING_LIMITS = { title: LIMITS.line, series: 80, notes: 20000, attendees: 60 } as const;

const updateMeeting: Access = ({ req }) => {
  const user = newsroomUser(req.user);
  if (!user) return false;
  if (atLeast(user, "editor")) return true;
  return { attendees: { in: [user.id] } };
};

/** A series key is a short lowercase slug ("weekly-budget"), so the next meeting finds its predecessors. */
export function seriesKey(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const key = value.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, MEETING_LIMITS.series);
  return key || null;
}

const shape: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  const user = requestUser(req);
  const trusted = req.context?.bylineSystem === true || req.context?.bylineImport === true;
  if (operation === "create") data.createdBy = user?.id ?? data.createdBy ?? null;
  if (typeof data.title === "string") data.title = data.title.replace(/\s+/g, " ").trim().slice(0, MEETING_LIMITS.title);
  if (data.title !== undefined && !data.title) throw new APIError("Give the meeting a name.", 400);
  if (data.series !== undefined) data.series = seriesKey(data.series);
  if (data.attendees !== undefined) data.attendees = [...new Set(relationIds(data.attendees).map(Number))];
  const start = data.startAt !== undefined ? data.startAt : originalDoc?.startAt;
  const end = data.endAt !== undefined ? data.endAt : originalDoc?.endAt;
  if (!start) throw new APIError("Choose when the meeting starts.", 400);
  if (end && Date.parse(end) < Date.parse(start)) throw new APIError("The meeting can't end before it starts.", 400);
  if (data.decisions !== undefined) data.decisions = appendDecisions(data.decisions, originalDoc?.decisions, user?.id ?? null, trusted);
  return data;
};

export const Meetings: CollectionConfig = {
  slug: "meetings",
  labels: { singular: "Meeting", plural: "Meetings" },
  admin: { useAsTitle: "title", defaultColumns: ["title", "startAt", "series", "status"], group: "Newsroom", hidden: ({ user }) => !atLeast(newsroomUser(user), "administrator") },
  access: { read: signedIn, create: editorsOnly, update: updateMeeting, delete: editorsOnly },
  hooks: {
    beforeChange: [shape],
    afterChange: [eventProducer("meeting")],
    beforeDelete: [
      async ({ id, req }) => {
        // Action items outlive the meeting: they stay as ordinary newsroom tasks.
        await req.payload.update({ collection: "tasks", where: { meeting: { equals: id } }, data: { meeting: null }, req, overrideAccess: true, context: { bylineSystem: true } });
      }
    ]
  },
  fields: [
    { name: "title", type: "text", required: true, maxLength: MEETING_LIMITS.title, access: { update: editorsOnlyField } },
    { type: "row", fields: [
      { name: "startAt", type: "date", required: true, index: true, admin: { date: { pickerAppearance: "dayAndTime" } }, access: { update: editorsOnlyField } },
      { name: "endAt", type: "date", admin: { date: { pickerAppearance: "dayAndTime" } }, access: { update: editorsOnlyField } }
    ] },
    { name: "series", type: "text", index: true, maxLength: MEETING_LIMITS.series, admin: { description: "Meetings with the same series (\"weekly-budget\") carry open action items forward." }, access: { update: editorsOnlyField } },
    { name: "location", type: "text", maxLength: LIMITS.line, access: { update: editorsOnlyField } },
    { name: "status", type: "select", required: true, defaultValue: "scheduled", index: true, options: [{ value: "scheduled", label: "Scheduled" }, { value: "held", label: "Held" }, { value: "cancelled", label: "Cancelled" }], access: { update: editorsOnlyField } },
    { name: "attendees", type: "relationship", relationTo: "users", hasMany: true, index: true, maxRows: MEETING_LIMITS.attendees, access: { update: editorsOnlyField } },
    { name: "notes", type: "textarea", maxLength: MEETING_LIMITS.notes, admin: { description: "Newsroom-only. Attendees and editors keep them." } },
    {
      name: "decisions",
      type: "array",
      maxRows: LIMITS.decisions,
      admin: { description: "Append-only. Earlier decisions can't be edited or removed." },
      fields: [
        { name: "text", type: "textarea", required: true, maxLength: LIMITS.notes },
        { name: "decidedBy", type: "relationship", relationTo: "users", admin: { readOnly: true } },
        { name: "decidedAt", type: "date", admin: { readOnly: true, description: "Set by the server." } }
      ]
    },
    { name: "createdBy", type: "relationship", relationTo: "users", admin: { readOnly: true }, access: { update: () => false } }
  ]
};
