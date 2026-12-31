import {
  bodyPassages, mergePassages, mergeTokens, passageLabel, plainTokens, settleMerge, stable, tokensText, wordDiff,
  type MergeChoice, type MergeItem, type Passage, type SerializedNode, type WordPart, tokenParts
} from "@byline/editor/passages";
import { and, desc, eq } from "drizzle-orm";
import { APIError } from "payload";
import { relationId } from "../access/user";
import { attributionData } from "../activity/attribution";
import { collabRoleFor } from "../collab/access";
import { collaborationUrl } from "../collab/config";
import { collaborationReached, writingTogether } from "../collab/settings";
import { activeDocument, collabDb, notifyNews, retireDocument, type Drizzle } from "../collab/db";
import { checkpointStory, openStoryDocument } from "../collab/document";
import { COLLAB_FIELDS, readPath, storedValue, TEXT_FIELDS } from "../collab/fields";
import type { CollabRole } from "../collab/protocol";
import { inTransaction, lockRow } from "../db/locks";
import { writerIds } from "../newsroom/attention";
import { notify } from "../newsroom/notifications";
import { loadPeople, planFor, type ScreenContext } from "../newsroom/screen-models";
import { recordStoryActivity } from "../newsroom/story-activity";
import { alternativeKey } from "./alternative-content";
import { keepVersion, sealedVersion } from "./checkpoints";
import type { Snapshot } from "./compare";
import { storyAlternatives, storyCheckpoints, type AlternativeStatus, type DraftContent } from "./db";
import { changeDraft, readDraft, targetsFor, type DraftState } from "./draft";
import { credits, type Credit } from "./people";
import { deleteStorySuggestions } from "./suggestions";

/**
 * Alternative drafts of a Story (docs/collaborative-writing.md#alternatives):
 * another take on the same article, written beside it and merged back, or
 * put away. The Story keeps one accepted draft; an alternative is never
 * published, reviewed or previewed as the article.
 */

type Row = typeof storyAlternatives.$inferSelect;
const OPEN: readonly AlternativeStatus[] = ["open", "submitted"];

export type AlternativeView = {
  id: number; name: string; note: string | null; status: AlternativeStatus; author: Credit; createdAt: string; updatedAt: string; baseVersion: number; mergedVersion: number | null;
  closed: { by: Credit; at: string } | null;
  can: { write: boolean; merge: boolean; manage: boolean };
};

async function roleOn(ctx: ScreenContext, storyId: number): Promise<CollabRole> {
  const role = await collabRoleFor(ctx.req, storyId);
  if (!role) throw new APIError("You don't have access to this story's draft.", 403);
  return role;
}

async function rowFor(ctx: ScreenContext, storyId: number, id: number, lock = false): Promise<Row> {
  const db = await collabDb(ctx.req.payload, ctx.req);
  const query = db.select().from(storyAlternatives).where(and(eq(storyAlternatives.id, id), eq(storyAlternatives.storyId, storyId)));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw new APIError("That alternative draft doesn't exist.", 404);
  return row;
}

async function views(ctx: ScreenContext, rows: readonly Row[], role: CollabRole): Promise<AlternativeView[]> {
  const credit = await credits(ctx, rows.flatMap((row) => [row.author, row.closedBy]));
  return rows.map((row) => {
    const own = row.author === Number(ctx.user.id);
    const open = OPEN.includes(row.status);
    return {
      id: row.id, name: row.name, note: row.note, status: row.status, author: credit(row.author, row.origin, row.application), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      baseVersion: row.baseVersion, mergedVersion: row.mergedVersion, closed: row.closedAt ? { by: credit(row.closedBy), at: row.closedAt.toISOString() } : null,
      can: { write: open && (own || role === "write"), merge: open && role === "write", manage: own || role === "write" }
    };
  });
}

export async function storyAlternativeList(ctx: ScreenContext, storyId: number) {
  const role = await roleOn(ctx, storyId);
  const db = await collabDb(ctx.req.payload, ctx.req);
  const rows = await db.select().from(storyAlternatives).where(eq(storyAlternatives.storyId, storyId)).orderBy(desc(storyAlternatives.updatedAt)).limit(100);
  const on = (await writingTogether(ctx.req)).mode !== "off" && await collaborationReached(ctx.req);
  return { available: on, canCreate: role !== "view" && on, alternatives: await views(ctx, rows, role) };
}

/** Start another take from the draft as it is now. The version it starts from is kept for as long as it is. */
export async function createAlternative(ctx: ScreenContext, storyId: number, input: { name?: unknown; note?: unknown }) {
  const name = typeof input.name === "string" ? input.name.trim().slice(0, 120) : "";
  if (!name) throw new APIError("Give the alternative draft a name.", 400);
  const role = await roleOn(ctx, storyId);
  if (role === "view") throw new APIError("You can read this draft but not start another.", 403);
  if ((await writingTogether(ctx.req)).mode === "off" || !(await collaborationReached(ctx.req))) throw new APIError("Alternative drafts need writing together, which isn't turned on for this newsroom.", 409);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    await checkpointStory(ctx.req, storyId);
    const draft = await readDraft(ctx.req, storyId);
    const baseVersion = await sealedVersion(ctx.req, storyId);
    const content: DraftContent = { body: draft.body as DraftContent["body"], fields: draft.fields };
    const db = await collabDb(ctx.req.payload, ctx.req);
    const [row] = await db.insert(storyAlternatives).values({
      storyId, name, note: typeof input.note === "string" ? input.note.trim().slice(0, 2000) || null : null, author: Number(ctx.user.id), baseVersion, base: content, content, ...attributionData(ctx.req) as { origin: "direct" }
    }).returning();
    await recordStoryActivity(ctx.req, storyId, "alternative-created", row!.id);
    await notifyNews(db, storyId, "drafts");
    return (await views(ctx, [row!], role))[0]!;
  });
}

/** Where the browser connects to write in it (a shared document of its own). */
export async function openAlternative(ctx: ScreenContext, storyId: number, id: number) {
  const key = alternativeKey(id);
  const role = await collabRoleFor(ctx.req, storyId, key);
  if (!role) throw new APIError("You don't have access to this alternative draft.", 403);
  const row = await rowFor(ctx, storyId, id);
  if (!OPEN.includes(row.status)) throw new APIError("This alternative draft is closed.", 409);
  const document = await openStoryDocument(ctx.req, storyId, key);
  return { enabled: true as const, available: true as const, canToggle: false, role, url: collaborationUrl(), documentId: document.id, generation: document.generation, draft: key, alternative: (await views(ctx, [row], await roleOn(ctx, storyId)))[0]! };
}

async function contentNow(ctx: ScreenContext, storyId: number, row: Row): Promise<DraftContent> {
  const db = await collabDb(ctx.req.payload, ctx.req);
  const key = alternativeKey(row.id);
  if (!(await activeDocument(db, storyId, key))) return row.content;
  const draft = await readDraft(ctx.req, storyId, key);
  return { body: draft.body as DraftContent["body"], fields: draft.fields };
}

export async function alternativeSnapshot(ctx: ScreenContext, storyId: number, id: number): Promise<Snapshot> {
  await roleOn(ctx, storyId);
  const row = await rowFor(ctx, storyId, id);
  return { ref: `alt:${id}`, title: row.name, at: row.updatedAt.toISOString(), ...await contentNow(ctx, storyId, row) };
}

/** Rename it, explain it, propose it for merging, put it away or take it back out. */
export async function changeAlternative(ctx: ScreenContext, storyId: number, id: number, input: { name?: unknown; note?: unknown; status?: unknown }) {
  const role = await roleOn(ctx, storyId);
  return inTransaction(ctx.req, async () => {
    // The Story's lock first, the order every checkpoint uses.
    await lockRow(ctx.req, "stories", storyId);
    const row = await rowFor(ctx, storyId, id, true);
    if (role !== "write" && row.author !== Number(ctx.user.id)) throw new APIError("Only its author or someone who can edit the story can change this alternative draft.", 403);
    const values: Partial<Row> = { updatedAt: new Date() };
    if (typeof input.name === "string") {
      if (!input.name.trim()) throw new APIError("Give the alternative draft a name.", 400);
      values.name = input.name.trim().slice(0, 120);
    }
    if (typeof input.note === "string") values.note = input.note.trim().slice(0, 2000) || null;
    if (input.status !== undefined) {
      if (row.status === "merged") throw new APIError("This alternative draft was already merged.", 409);
      if (input.status === "archived") {
        await closeDocument(ctx, storyId, id, "archived");
        Object.assign(values, { status: "archived", closedBy: Number(ctx.user.id), closedAt: new Date() });
      } else if (input.status === "open" || input.status === "submitted") Object.assign(values, { status: input.status, closedBy: null, closedAt: null });
      else throw new APIError("Choose open, submitted or archived.", 400);
    }
    const db = await collabDb(ctx.req.payload, ctx.req);
    const [saved] = await db.update(storyAlternatives).set(values).where(eq(storyAlternatives.id, id)).returning();
    await notifyNews(db, storyId, "drafts");
    if (input.status === "submitted" && row.status !== "submitted") {
      await recordStoryActivity(ctx.req, storyId, "alternative-submitted", id);
      await notify(ctx.req, {
        kind: "suggestions", story: storyId, detail: saved!.name, data: { tab: "drafts" }, dedupe: `alternative:${id}:${ctx.now.toISOString().slice(0, 10)}`,
        recipients: async () => {
          const [people, story, plan] = await Promise.all([loadPeople(ctx), ctx.req.payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true, req: ctx.req }), planFor(ctx, storyId)]);
          return [...writerIds(people, story, plan), relationId(plan.editor)];
        }
      });
    }
    return (await views(ctx, [saved!], role))[0]!;
  });
}

/** Save what was written in it, then stop the shared document behind it. */
async function closeDocument(ctx: ScreenContext, storyId: number, id: number, reason: string) {
  const key = alternativeKey(id);
  await checkpointStory(ctx.req, storyId, { key });
  const db = await collabDb(ctx.req.payload, ctx.req);
  const document = await activeDocument(db, storyId, key, { lock: true });
  if (document) await retireDocument(db, document.id, reason);
}

/** Throw an alternative away for good. Its author's own, or anyone's for an editor of the story. */
export async function discardAlternative(ctx: ScreenContext, storyId: number, id: number) {
  const role = await roleOn(ctx, storyId);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    const row = await rowFor(ctx, storyId, id, true);
    if (role !== "write" && row.author !== Number(ctx.user.id)) throw new APIError("Only its author or someone who can edit the story can discard this alternative draft.", 403);
    if (row.status === "merged") throw new APIError("A merged alternative draft is part of the story's history.", 409);
    await closeDocument(ctx, storyId, id, "discarded");
    const db = await collabDb(ctx.req.payload, ctx.req);
    await db.delete(storyAlternatives).where(eq(storyAlternatives.id, id));
    await notifyNews(db, storyId, "drafts");
    return { discarded: true };
  });
}

/* ------------------------------------------------------------------------ merging */

const LABELS: Record<string, string> = { headline: "Headline", deck: "Deck", kicker: "Kicker", featuredCaption: "Lead caption", reportingNote: "Reporting note", section: "Section", topics: "Topics", contributors: "Byline", featuredMedia: "Lead image", format: "Format", "video.url": "Video", presentation: "Opening", immersiveAlignment: "Headline position", featureWidth: "Image width", splitImageSide: "Image side", siteNavigation: "Site navigation", nothingburger: "Nothingburger" };
/** Facts of the Story rather than of a draft: an alternative never moves its address or its first publication date. */
const OWN = new Set(["slug", "publishedAt"]);

type FieldMerge = { field: string; label: string; text: boolean; state: "same" | "proposed" | "merged" | "conflict"; base: unknown; current: unknown; proposed: unknown; result: unknown };

export function mergeFields(base: Record<string, unknown>, current: Record<string, unknown>, proposed: Record<string, unknown>): FieldMerge[] {
  return COLLAB_FIELDS.filter((field) => !OWN.has(field)).map((field) => {
    const [was, a, b] = [base, current, proposed].map((source) => { const value = field === "nothingburger" ? storedValue(field, readPath(source, field)) : readPath(source, field) ?? null; return value === "" ? null : value; });
    const [w, x, y] = [stable(was), stable(a), stable(b)];
    const text = (TEXT_FIELDS as readonly string[]).includes(field);
    const entry = { field, label: LABELS[field] ?? field, text, base: was, current: a, proposed: b };
    if (y === w || x === y) return { ...entry, state: "same" as const, result: a };
    if (x === w) return { ...entry, state: "proposed" as const, result: b };
    const merged = text ? mergeTokens(plainTokens(String(was ?? "")), plainTokens(String(a ?? "")), plainTokens(String(b ?? ""))) : null;
    return merged ? { ...entry, state: "merged" as const, result: tokensText(merged) } : { ...entry, state: "conflict" as const, result: null };
  });
}

type Side = { label: string; text: string; kind: Passage["kind"]; type: string; blockType: string | null }[];
export type MergeItemView = Omit<MergeItem, "base" | "current" | "proposed" | "result"> & { base: Side; current: Side; proposed: Side; result: Side | null; parts: WordPart[]; canWrite: boolean };
export type FieldMergeView = FieldMerge & { parts: WordPart[] | null };
export type MergeView = { alternative: AlternativeView; revision: string; fields: FieldMergeView[]; items: MergeItemView[]; conflicts: number; changes: number };

const side = (passages: readonly Passage[]): Side => passages.map((entry) => ({ label: passageLabel(entry), text: entry.text, kind: entry.kind, type: entry.type, blockType: entry.blockType }));

async function plan(ctx: ScreenContext, storyId: number, row: Row, draft: DraftState) {
  const content = await contentNow(ctx, storyId, row);
  return {
    items: mergePassages(bodyPassages(row.base.body), draft.passages.map((entry) => entry.passage), bodyPassages(content.body)),
    fields: mergeFields(row.base.fields, draft.fields, content.fields),
    revision: `${draft.revision}.${stable(content).length}.${row.updatedAt.getTime()}`
  };
}

/** What merging would do: every change the alternative makes, and which ones need a decision. */
export async function mergePreview(ctx: ScreenContext, storyId: number, id: number): Promise<MergeView> {
  const role = await roleOn(ctx, storyId);
  if (role !== "write") throw new APIError("Only people who can edit this story can merge into it.", 403);
  const row = await rowFor(ctx, storyId, id);
  if (!OPEN.includes(row.status)) throw new APIError("This alternative draft is closed.", 409);
  // Saved first, so the revision below only moves when someone writes.
  await inTransaction(ctx.req, async () => { await lockRow(ctx.req, "stories", storyId); await checkpointStory(ctx.req, storyId, { key: alternativeKey(id) }); });
  const fresh = await rowFor(ctx, storyId, id);
  const { items, fields, revision } = await plan(ctx, storyId, fresh, await readDraft(ctx.req, storyId));
  const only = (list: readonly Passage[]) => (list.length === 1 && list[0]!.kind === "text" ? list[0]! : null);
  return {
    alternative: (await views(ctx, [fresh], role))[0]!, revision,
    fields: fields.map((entry) => ({ ...entry, parts: entry.text && entry.state !== "same" ? wordDiff(String(entry.current ?? ""), String(entry.result ?? entry.proposed ?? "")) : null })),
    items: items.map((item) => {
      const [from, to] = [only(item.current), only(item.result ?? item.proposed)];
      return {
        id: item.id, state: item.state, reason: item.reason, base: side(item.base), current: side(item.current), proposed: side(item.proposed), result: item.result && side(item.result),
        parts: item.state !== "same" && from && to ? tokenParts(from.tokens, to.tokens) : [], canWrite: [...item.base, ...item.current, ...item.proposed].every((entry) => entry.kind === "text")
      };
    }),
    conflicts: items.filter((item) => item.state === "conflict").length + fields.filter((entry) => entry.state === "conflict").length,
    changes: items.filter((item) => item.state !== "same").length + fields.filter((entry) => entry.state !== "same").length
  };
}

function readChoices(value: unknown): Record<string, MergeChoice> {
  const choices: Record<string, MergeChoice> = {};
  if (!value || typeof value !== "object") return choices;
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    const choice = raw as { use?: unknown; text?: unknown };
    if (choice?.use === "text" && typeof choice.text === "string" && choice.text.length < 60_000) choices[id] = { use: "text", text: choice.text };
    else if (choice?.use === "current" || choice?.use === "proposed" || choice?.use === "both" || choice?.use === "merged") choices[id] = { use: choice.use };
  }
  return choices;
}

/**
 * Merge an alternative into the draft. Worked out again here on both drafts as
 * they are now; if either changed since the person looked, nothing happens and
 * they look again. The draft before the merge is kept as a named version.
 */
export async function mergeAlternative(ctx: ScreenContext, storyId: number, id: number, input: { revision?: unknown; choices?: unknown }) {
  const role = await roleOn(ctx, storyId);
  if (role !== "write") throw new APIError("Only people who can edit this story can merge into it.", 403);
  const choices = readChoices(input.choices);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    await checkpointStory(ctx.req, storyId, { key: alternativeKey(id) });
    const row = await rowFor(ctx, storyId, id, true);
    if (row.status === "merged") return { merged: true, version: row.mergedVersion, already: true };
    if (!OPEN.includes(row.status)) throw new APIError("This alternative draft is closed.", 409);
    await checkpointStory(ctx.req, storyId);
    const before = await sealedVersion(ctx.req, storyId);
    await keepVersion(ctx.req, storyId, before, `Before merging “${row.name}”`);
    const result = await changeDraft(ctx.req, storyId, async (draft) => {
      const { items, fields, revision } = await plan(ctx, storyId, row, draft);
      if (revision !== input.revision) throw new APIError("One of the drafts changed. Look at the merge again.", 409, { code: "stale_revision" }, true);
      const { nodes, unsettled } = settleMerge(items, choices);
      const patch: Record<string, unknown> = {};
      for (const entry of fields) {
        const choice = choices[`field:${entry.field}`];
        if (entry.state === "conflict" && (!choice || choice.use === "merged" || choice.use === "both")) { unsettled.push(`field:${entry.field}`); continue; }
        const value = !choice || choice.use === "merged" ? entry.result : choice.use === "current" || choice.use === "both" ? entry.current : choice.use === "proposed" ? entry.proposed : entry.text ? choice.text : entry.current;
        if (stable(value) === stable(entry.current)) continue;
        if (entry.field === "video.url") patch.video = { url: value };
        else patch[entry.field] = value;
      }
      if (unsettled.length) throw new APIError("Some changes still need a decision.", 409, { code: "unsettled", items: unsettled }, true);
      return { passages: targetsFor(draft.passages, nodes as SerializedNode[]), fields: patch };
    }, { authors: row.author ? [row.author] : [] });
    await closeDocument(ctx, storyId, id, "merged");
    const now = new Date();
    const db = await collabDb(ctx.req.payload, ctx.req);
    await db.update(storyAlternatives).set({ status: "merged", mergedVersion: result.version, closedBy: Number(ctx.user.id), closedAt: now, updatedAt: now }).where(eq(storyAlternatives.id, id));
    await recordStoryActivity(ctx.req, storyId, "alternative-merged", id);
    await notifyNews(db, storyId, "drafts");
    return { merged: true, version: result.version, already: false };
  });
}

/** A permanently deleted Story takes its suggestions, names and alternative drafts with it. */
export async function deleteStoryWriting(db: Drizzle, storyId: number) {
  await deleteStorySuggestions(db, storyId);
  await db.delete(storyCheckpoints).where(eq(storyCheckpoints.storyId, storyId));
  await db.delete(storyAlternatives).where(eq(storyAlternatives.storyId, storyId));
}

