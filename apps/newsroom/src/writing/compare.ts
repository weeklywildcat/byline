import { bodyPassages, comparePassages, countChanges, passageLabel, stable, type ChangeCounts, type ComparedRow, type Passage, type SerializedBody, type SerializedNode, wordDiff, type WordPart } from "@byline/editor/passages";
import { APIError } from "payload";
import { scopeManages, storyScope } from "../access/story-context";
import { sameId } from "../access/user";
import { contentFields } from "../collab/document";
import { readPath } from "../collab/fields";
import type { ScreenContext } from "../newsroom/screen-models";
import { recordStoryActivity } from "../newsroom/story-activity";
import type { Story } from "../payload-types";
import { alternativeIdOf } from "./alternative-content";
import { changeDraft, readDraft } from "./draft";

/**
 * Comparing any two drafts of a Story (docs/collaborative-writing.md#comparing):
 * saved versions, the published one, the draft as it is now and alternative
 * drafts. One comparison for the history, suggestions, merges and apps, on the
 * same engine review uses.
 */

export type Snapshot = { ref: string; title: string; at: string | null; body: SerializedBody; fields: Record<string, unknown> };

const FIELD_LABELS: Array<[path: string, label: string, kind: "text" | "value"]> = [
  ["headline", "Headline", "text"], ["deck", "Deck", "text"], ["kicker", "Kicker", "text"], ["slug", "Slug", "text"], ["featuredMedia", "Lead image", "value"], ["featuredCaption", "Lead caption", "text"],
  ["section", "Section", "value"], ["topics", "Topics", "value"], ["contributors", "Byline", "value"], ["publishedAt", "First publication date", "value"], ["format", "Format", "value"], ["video.url", "Video", "text"],
  ["presentation", "Opening", "value"], ["immersiveAlignment", "Headline position", "value"], ["featureWidth", "Image width", "value"], ["splitImageSide", "Image side", "value"], ["siteNavigation", "Site navigation", "value"], ["nothingburger", "Nothingburger", "value"], ["reportingNote", "Reporting note", "text"]
];

const contentOf = (ref: string, title: string, at: string | null, story: Partial<Story>): Snapshot => ({ ref, title, at, body: (story.body ?? { root: { children: [] } }) as unknown as SerializedBody, fields: contentFields(story as Record<string, unknown>) });

export async function requireVersionReader(ctx: ScreenContext, storyId: number) {
  if (!scopeManages(await storyScope(ctx.req), storyId)) throw new APIError("Versions are unavailable for this story or your account.", 403);
}

/** `current`, `published`, a version id, or `alt:<id>`. The caller's own version access is enforced for each. */
export async function snapshotOf(ctx: ScreenContext, storyId: number, ref: string): Promise<Snapshot> {
  const { payload } = ctx.req;
  if (ref === "current") {
    await requireVersionReader(ctx, storyId);
    const draft = await readDraft(ctx.req, storyId);
    return { ref, title: "Current draft", at: null, body: draft.body, fields: draft.fields };
  }
  if (ref === "published") {
    const { docs } = await payload.findVersions({ collection: "stories", where: { and: [{ parent: { equals: storyId } }, { "version._status": { equals: "published" } }] }, sort: ["-updatedAt", "-id"], limit: 1, depth: 0, req: ctx.req, overrideAccess: false });
    if (!docs[0]) throw new APIError("This story hasn't been published.", 404);
    return contentOf(ref, "Published", docs[0].updatedAt, docs[0].version as Story);
  }
  if (alternativeIdOf(ref)) {
    const { alternativeSnapshot } = await import("./alternatives");
    return alternativeSnapshot(ctx, storyId, alternativeIdOf(ref)!);
  }
  if (!/^[1-9]\d{0,9}$/.test(ref)) throw new APIError("Choose two versions to compare.", 400);
  const row = await payload.findVersionByID({ collection: "stories", id: ref, depth: 0, req: ctx.req, overrideAccess: false });
  if (!sameId(row.parent, storyId)) throw new APIError("This version does not belong to this story.", 404);
  return contentOf(ref, "Version", row.updatedAt, row.version as Story);
}

export type FieldChange = { field: string; label: string; parts: WordPart[] | null; before: unknown; after: unknown };
export type PassageView = { label: string; kind: Passage["kind"]; type: string; tag: string | null; text: string; blockType: string | null; media: number[] };
export type RowView = { id: string; change: ComparedRow["change"]; before: PassageView | null; after: PassageView | null; parts: WordPart[]; fields: string[]; notes: string[] };
export type Comparison = { from: { ref: string; title: string; at: string | null }; to: { ref: string; title: string; at: string | null }; fields: FieldChange[]; rows: RowView[]; counts: ChangeCounts };

function mediaIn(value: unknown, out: number[] = []): number[] {
  if (Array.isArray(value)) for (const entry of value) mediaIn(entry, out);
  else if (value && typeof value === "object") for (const [key, entry] of Object.entries(value)) {
    if (/^(media|image|poster|portrait)$/.test(key) && Number(typeof entry === "object" && entry ? (entry as { id?: unknown }).id : entry) > 0) out.push(Number(typeof entry === "object" ? (entry as { id?: unknown }).id : entry));
    else mediaIn(entry, out);
  }
  return out;
}

const view = (passage: Passage | null): PassageView | null => passage && {
  label: passageLabel(passage), kind: passage.kind, type: passage.type, tag: typeof passage.attrs.tag === "string" ? passage.attrs.tag : null, text: passage.text, blockType: passage.blockType, media: mediaIn(passage.fields)
};

const SHAPE: Record<string, string> = { type: "Changed to", tag: "Heading level", align: "Alignment", indent: "Indent", listType: "List style", start: "Numbering" };
const readable = (name: string) => name.replace(/([A-Z])/g, " $1").replace(/^./, (first) => first.toUpperCase()).toLowerCase().replace(/^./, (first) => first.toUpperCase());

/** What changed about a block or a passage's shape, in words. */
function rowNotes(row: ComparedRow): string[] {
  if (row.change !== "changed" || !row.before || !row.after) return [];
  if (row.before.kind === "text") {
    const kind = row.fields.includes("type") || row.fields.includes("tag") ? [`${passageLabel(row.before)} changed to ${passageLabel(row.after).toLowerCase()}`] : [];
    return [...kind, ...row.fields.filter((name) => name !== "type" && name !== "tag").map((name) => `${SHAPE[name] ?? readable(name)} changed`)];
  }
  const media = mediaIn(row.before.fields).join() !== mediaIn(row.after.fields).join();
  return [...(media ? [`${passageLabel(row.after)} replaced`] : []), ...row.fields.filter((name) => !/^(media|image)$/.test(name) || !media).map((name) => `${readable(name)} changed`)];
}

export function compareSnapshots(before: Snapshot, after: Snapshot): { fields: FieldChange[]; rows: ComparedRow[] } {
  const fields = FIELD_LABELS.flatMap(([field, label, kind]): FieldChange[] => {
    const a = readPath(before.fields, field) ?? null;
    const b = readPath(after.fields, field) ?? null;
    if (stable(a) === stable(b) || (!a && !b)) return [];
    return [{ field, label, before: a, after: b, parts: kind === "text" ? wordDiff(String(a ?? ""), String(b ?? "")) : null }];
  });
  return { fields, rows: comparePassages(bodyPassages(before.body), bodyPassages(after.body)) };
}

/** A caption or other words inside a block, compared word by word too. */
const blockParts = (row: ComparedRow): WordPart[] => (row.parts.length || row.change !== "changed" ? row.parts : row.before!.text === row.after!.text ? [] : wordDiff(row.before!.text, row.after!.text));

export async function compareDrafts(ctx: ScreenContext, storyId: number, input: { from?: string | null; to?: string | null }): Promise<Comparison> {
  const [from, to] = [await snapshotOf(ctx, storyId, input.from || "published"), await snapshotOf(ctx, storyId, input.to || "current")];
  const { fields, rows } = compareSnapshots(from, to);
  return {
    from: { ref: from.ref, title: from.title, at: from.at }, to: { ref: to.ref, title: to.title, at: to.at }, fields, counts: countChanges(rows),
    rows: rows.map((row) => ({ id: row.id, change: row.change, before: view(row.before), after: view(row.after), parts: blockParts(row), fields: row.fields, notes: rowNotes(row) }))
  };
}

/** How much each listed version changed from the one after it in the list. */
export async function versionCounts(ctx: ScreenContext, storyId: number, ids: string[]): Promise<Record<string, ChangeCounts & { fields: string[] }>> {
  const refs = ids.filter((id) => /^[1-9]\d{0,9}$/.test(id)).slice(0, 31);
  if (!refs.length) return {};
  const { docs } = await ctx.req.payload.findVersions({ collection: "stories", where: { and: [{ parent: { equals: storyId } }, { id: { in: refs } }] }, limit: refs.length, pagination: false, depth: 0, req: ctx.req, overrideAccess: false });
  const found = new Map(docs.map((row) => [String(row.id), contentOf(String(row.id), "", row.updatedAt, row.version as Story)]));
  const counts: Record<string, ChangeCounts & { fields: string[] }> = {};
  for (let index = 0; index < refs.length - 1; index += 1) {
    const [after, before] = [found.get(refs[index]!), found.get(refs[index + 1]!)];
    if (!after || !before) continue;
    const { fields, rows } = compareSnapshots(before, after);
    counts[refs[index]!] = { ...countChanges(rows), fields: fields.map((entry) => entry.label) };
  }
  return counts;
}

/**
 * Put one passage, or one field, back as it was in an earlier version, leaving
 * the rest of the draft alone. The draft has to be what the person was looking at.
 */
export async function restorePassage(ctx: ScreenContext, storyId: number, input: { from?: unknown; row?: unknown; field?: unknown; current?: unknown }) {
  await requireVersionReader(ctx, storyId);
  const source = await snapshotOf(ctx, storyId, String(input.from ?? ""));
  const result = await changeDraft(ctx.req, storyId, (draft) => {
    const now: Snapshot = { ref: "current", title: "", at: null, body: draft.body, fields: draft.fields };
    const compared = compareSnapshots(source, now);
    if (typeof input.field === "string") {
      const change = compared.fields.find((entry) => entry.field === input.field);
      if (!change) throw new APIError("That is already the same.", 409);
      if (stable(change.after) !== stable(input.current ?? null)) throw new APIError("The draft changed. Look at it again before restoring.", 409);
      if (change.field === "publishedAt") throw new APIError("The publication date can't be restored on its own.", 400);
      return { fields: change.field === "video.url" ? { video: { url: change.before } } : { [change.field]: change.before } };
    }
    const at = compared.rows.findIndex((row) => row.id === input.row);
    const row = compared.rows[at];
    if (!row || row.change === "same") throw new APIError("That passage is already the same.", 409);
    if ((row.after?.text ?? null) !== (input.current ?? null)) throw new APIError("The draft changed. Look at it again before restoring.", 409);
    const passages: Array<{ from: number | null; node: SerializedNode }> = [];
    compared.rows.forEach((entry, index) => {
      const chosen = index === at ? entry.before : entry.after;
      if (chosen) passages.push({ from: entry.afterIndex, node: chosen.node });
    });
    return { passages };
  });
  if (result.changed) await recordStoryActivity(ctx.req, storyId, "passage-restored");
  return { changed: result.changed, version: result.version };
}
