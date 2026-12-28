import type { CollectionConfig, Where } from "payload";
import { inIds, storyScope } from "../access/story-context";
import { nobody } from "../access/user";
import { attributionFields } from "../activity/attribution";

export const StoryNotes: CollectionConfig = {
  slug: "story-notes",
  admin: { hidden: true },
  lockDocuments: false,
  access: {
    read: async ({ req }) => {
      const scope = await storyScope(req);
      if (!scope || scope.all) return Boolean(scope);
      // A comment on the draft quotes it, and a published story's unpublished rewrite is its managers' (collab/access.ts).
      const participant: Where = { and: [inIds("story", scope.participant), { or: [{ onDraft: { not_equals: true } }, { "story._status": { not_equals: "published" } }] }] };
      return { or: [inIds("story", scope.managed), participant] };
    },
    create: nobody, update: nobody, delete: nobody
  },
  fields: [
    { name: "story", type: "relationship", relationTo: "stories", required: true, index: true },
    { name: "author", type: "relationship", relationTo: "users" },
    { name: "text", type: "textarea", required: true, maxLength: 4000 },
    { name: "resolved", type: "checkbox", defaultValue: false, index: true },
    // A comment on words in the draft (docs/collaborative-writing.md#comments): what was quoted, and where it was.
    { name: "onDraft", type: "checkbox", defaultValue: false },
    { name: "anchor", type: "json" },
    { name: "suggestion", type: "number", index: true },
    { name: "alternative", type: "number", index: true },
    { name: "replies", type: "array", maxRows: 100, fields: [
      { name: "author", type: "relationship", relationTo: "users" },
      { name: "text", type: "textarea", required: true, maxLength: 4000 },
      { name: "at", type: "date", required: true },
      ...attributionFields()
    ] },
    // In Byline or through a connected app (docs/newsroom-activity.md#attribution).
    ...attributionFields()
  ]
};
