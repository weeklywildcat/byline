import type { CollectionSlug, NumberField, PayloadRequest, TextField, Where } from "payload";
import { isSlug, slugify } from "../domain/slug";

/**
 * `base`, or `base` with a numeric suffix if another document holds it. Trashed
 * documents keep their slug in the unique index, so they count too.
 */
async function freeSlug(base: string, collection: CollectionSlug, ownId: number | string | undefined, req: PayloadRequest): Promise<string> {
  for (let attempt = 1; attempt < 50; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base.slice(0, 115)}-${attempt}`;
    const where: Where = ownId ? { and: [{ slug: { equals: candidate } }, { id: { not_equals: ownId } }] } : { slug: { equals: candidate } };
    const { totalDocs } = await req.payload.count({ collection, where, trash: true, overrideAccess: true, req });
    if (totalDocs === 0) return candidate;
  }
  return `${base.slice(0, 100)}-${Date.now()}`;
}

/**
 * A unique slug. Left empty, it is generated from `from` and made unique with
 * a numeric suffix; a slug someone typed is kept as typed and a duplicate is
 * refused. An existing slug never changes on its own (URLs depend on it), with
 * one exception: a draft's slug that another document already holds is
 * suffixed on the way to Trash, which would otherwise be refused.
 */
export function slugField(from: string, collection: CollectionSlug, overrides: Partial<TextField> = {}): TextField {
  return {
    name: "slug",
    type: "text",
    required: true,
    unique: true,
    index: true,
    admin: { position: "sidebar", description: "Part of the public URL. Changing a published Story, Page or Section path preserves the old address with a redirect." },
    validate: (value: unknown) => (isSlug(value) ? true : "Use lowercase letters, numbers and hyphens."),
    hooks: {
      beforeValidate: [
        async ({ value, data, originalDoc, req }) => {
          const current: string | undefined = typeof value === "string" && value.trim() !== "" ? slugify(value) : originalDoc?.slug || undefined;
          // Moving to Trash writes the latest draft over the stored document, and draft saves never check its slug.
          if (data?.deletedAt && current) return freeSlug(current, collection, originalDoc?.id, req);
          if (current !== undefined) return current;
          const base = slugify(data?.[from]);
          return base ? freeSlug(base, collection, originalDoc?.id, req) : null;
        }
      ]
    },
    ...overrides
  } as TextField;
}

/** Historical import provenance. Keep the existing column name for database compatibility. */
export function legacyIdField(name = "legacyWordPressId", label = "Source record ID"): NumberField {
  return {
    name,
    label,
    type: "number",
    index: true,
    admin: { readOnly: true, position: "sidebar", condition: (data) => Boolean(data?.[name]) },
    access: { update: () => false, create: ({ req }) => req.context?.bylineImport === true }
  };
}
