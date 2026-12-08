import type { CollectionConfig, Field, Where } from "payload";
import { collectionScope } from "../access/collection-context";
import { inIds, storyScope } from "../access/story-context";
import { nobody } from "../access/user";
import { attributionFields } from "../activity/attribution";
import { LOGGED_ACTIONS, OPEN_ACTIONS, OPEN_PROJECT_ACTIONS } from "../activity/catalog";

/**
 * The newsroom activity log (docs/newsroom-activity.md). The slug predates
 * activity outside stories and is kept, like `collections` for Projects.
 * Native rows are written only by `recordActivity`, in the same transaction as the
 * change they describe, and never edited. The offline archive importer writes
 * reviewed historical evidence with its original time and provenance.
 *
 * Who reads a row follows the record it is about:
 * - a Story's events: its managers; a participant (assigned work only)
 *   reads just their own actions on it, never the story's audit trail;
 * - a Project's own tasks: its lead, members and editors;
 * - a Project's creation, milestones and decisions, media and data
 *   projects: every account, as those records are readable to everyone;
 * - polls: editors, who manage polls.
 * Confidential reporting material is checked again when the feed is read.
 */
// Only the operator's offline history import may populate these fields. No
// HTTP or MCP caller can create, edit or forge imported activity.
const historicalFields: Field[] = [
  { name: "historicalKey", type: "text", unique: true, maxLength: 100 },
  { name: "historicalSource", type: "select", options: ["ionos_wp", "bell_wp"] },
  { name: "historicalEvidence", type: "select", options: ["revision", "recorded", "unattributed", "verified-media"] },
  { name: "historicalBatch", type: "text", index: true, maxLength: 100 },
  { name: "historicalImportedAt", type: "date" }
].map((field) => ({ ...field, access: { create: () => false, update: () => false } })) as Field[];

export const StoryActivity: CollectionConfig = {
  slug: "story-activity",
  admin: { hidden: true },
  lockDocuments: false,
  access: {
    read: async ({ req }) => {
      const [stories, projects] = await Promise.all([storyScope(req), collectionScope(req)]);
      if (!stories || !projects) return false;
      if (stories.all) return true;
      const noStory: Where = { story: { exists: false } };
      const managedProjects = projects.all ? [] : [...projects.led, ...projects.member];
      return {
        or: [
          inIds("story", stories.managed),
          { and: [inIds("story", stories.participant), { actor: { equals: stories.user.id } }] },
          { and: [noStory, inIds("project", managedProjects)] },
          { and: [noStory, { project: { exists: true } }, { action: { in: OPEN_PROJECT_ACTIONS } }] },
          { and: [noStory, { project: { exists: false } }, { action: { in: OPEN_ACTIONS } }] }
        ]
      };
    },
    create: nobody, update: nobody, delete: nobody
  },
  indexes: [{ fields: ["actor", "createdAt"] }, { fields: ["project", "createdAt"] }, { fields: ["story", "createdAt"] }],
  fields: [
    { name: "story", type: "relationship", relationTo: "stories", index: true },
    { name: "project", type: "relationship", relationTo: "collections", index: true },
    { name: "action", type: "select", required: true, index: true, options: [...LOGGED_ACTIONS] },
    // Null for Byline's own work (a job, a scheduled publication) and where no account was recorded.
    { name: "actor", type: "relationship", relationTo: "users", index: true },
    { name: "recordId", type: "number" },
    // A record with a text id (a milestone, a decision).
    { name: "recordKey", type: "text", maxLength: 64 },
    // What `recordId`/`recordKey` names when the action alone doesn't say (reporting material is a note or a file).
    {
      name: "subject", type: "select",
      options: ["media", "poll", "data-project", "reporting-note", "reporting-file", "task", "milestone", "decision"].map((value) => ({ value, label: value }))
    },
    // Who arranged a system action (a scheduled publication); never the actor.
    { name: "onBehalfOf", type: "relationship", relationTo: "users" },
    ...historicalFields,
    ...attributionFields()
  ]
};
