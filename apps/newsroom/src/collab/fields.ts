/**
 * The Story fields a collaborative document carries besides the body
 * (docs/adr/0001-collaborative-editing.md#documents-persistence-and-saved-state).
 * Shared by the browser (form ↔ Yjs), the collaboration server (validation)
 * and materialization (Yjs → Payload draft). No server or React imports.
 *
 * Every field a writer edits in the Story screen is here: while a Story
 * collaborates the browser never autosaves it, so a field missing from this
 * list would never be saved.
 */
import { Doc, Map as YMap, Text as YText } from "yjs";

/** Words people type together: synced character by character. */
export const TEXT_FIELDS = ["headline", "deck", "kicker", "featuredCaption", "reportingNote", "slug"] as const;
/** Choices and references: the last choice wins, per field. */
export const VALUE_FIELDS = ["section", "topics", "contributors", "featuredMedia", "format", "video.url", "presentation", "immersiveAlignment", "featureWidth", "splitImageSide", "siteNavigation", "nothingburger", "publishedAt"] as const;
/** Only editors may change these (field access on the collection); the server rejects other writers' updates to them. */
export const EDITOR_ONLY_FIELDS = ["publishedAt"] as const;

export type TextField = (typeof TEXT_FIELDS)[number];
export type ValueField = (typeof VALUE_FIELDS)[number];
export type CollabField = TextField | ValueField;
export const COLLAB_FIELDS: readonly CollabField[] = [...TEXT_FIELDS, ...VALUE_FIELDS];

/** Top-level Yjs types a Story document may contain. Anything else in an update is refused. */
export const FIELDS_ROOT = "fields";
export const DOCUMENT_ROOTS = ["body", FIELDS_ROOT] as const;

const isText = (field: string): field is TextField => (TEXT_FIELDS as readonly string[]).includes(field);

function relationId(value: unknown): unknown {
  if (value && typeof value === "object" && "id" in value) return (value as { id: unknown }).id;
  return value;
}

/** A form or document value in the shape the shared document stores (relations as ids). */
export function storedValue(field: CollabField, value: unknown): unknown {
  // A switch: drafts and shared documents from before it existed say nothing, which is off.
  if (field === "nothingburger") return value === true;
  if (value === undefined) return null;
  if (field === "topics" || field === "contributors") return Array.isArray(value) ? value.map(relationId) : [];
  if (field === "section" || field === "featuredMedia") return relationId(value) ?? null;
  return value;
}

export function fieldsMap(doc: Doc): YMap<unknown> {
  return doc.getMap(FIELDS_ROOT);
}

/** Read a Story-shaped value from a nested path ("video.url"). */
export function readPath(source: Record<string, unknown> | null | undefined, path: string): unknown {
  let value: unknown = source;
  for (const part of path.split(".")) {
    if (!value || typeof value !== "object") return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

/** Write a nested path into a Story-shaped object. */
export function writePath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let cursor = target;
  for (const part of parts.slice(0, -1)) {
    const next = cursor[part];
    cursor = cursor[part] = next && typeof next === "object" ? { ...(next as Record<string, unknown>) } : {};
  }
  cursor[parts.at(-1)!] = value;
}

/** Seed the fields map from a Story draft (once, on the server, in the same transaction as the body). */
export function seedFields(doc: Doc, story: Record<string, unknown>): void {
  const map = fieldsMap(doc);
  doc.transact(() => {
    for (const field of COLLAB_FIELDS) {
      const value = storedValue(field, readPath(story, field));
      if (isText(field)) {
        const text = new YText();
        if (typeof value === "string" && value) text.insert(0, value);
        map.set(field, text);
      } else map.set(field, value);
    }
  });
}

/** The shared fields as a Story patch (`{ headline, video: { url }, ... }`). */
export function readFields(doc: Doc): Record<string, unknown> {
  const map = fieldsMap(doc);
  const out: Record<string, unknown> = {};
  for (const field of COLLAB_FIELDS) {
    if (!map.has(field)) continue;
    const value = map.get(field);
    writePath(out, field, value instanceof YText ? value.toString() : value ?? null);
  }
  return out;
}

/** The shortest edit turning `before` into `after`, as one splice (enough for typing, pasting and replacing). */
export function textSplice(before: string, after: string): { index: number; remove: number; insert: string } | null {
  if (before === after) return null;
  let start = 0;
  const max = Math.min(before.length, after.length);
  while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let end = 0;
  while (end < max - start && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end += 1;
  // Never split a surrogate pair.
  if (start > 0 && /[\uD800-\uDBFF]/.test(before[start - 1]!)) start -= 1;
  if (end > 0 && /[\uDC00-\uDFFF]/.test(before[before.length - end]!)) end -= 1;
  return { index: start, remove: before.length - start - end, insert: after.slice(start, after.length - end) };
}

/** Apply a local form change to the shared document. Returns whether anything changed. */
export function writeField(doc: Doc, field: CollabField, next: unknown, origin?: unknown): boolean {
  const map = fieldsMap(doc);
  const value = storedValue(field, next);
  let changed = false;
  doc.transact(() => {
    if (isText(field)) {
      let text = map.get(field);
      if (!(text instanceof YText)) {
        text = new YText();
        map.set(field, text);
        changed = true;
      }
      const splice = textSplice((text as YText).toString(), typeof value === "string" ? value : "");
      if (splice) {
        if (splice.remove) (text as YText).delete(splice.index, splice.remove);
        if (splice.insert) (text as YText).insert(splice.index, splice.insert);
        changed = true;
      }
    } else if (JSON.stringify(map.get(field) ?? null) !== JSON.stringify(value ?? null)) {
      map.set(field, value);
      changed = true;
    }
  }, origin);
  return changed;
}

export function isCollabField(path: string): path is CollabField {
  return (COLLAB_FIELDS as readonly string[]).includes(path);
}
