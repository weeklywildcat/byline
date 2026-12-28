import {
  isTextPassage, kindOfChange, passageLabel, placeChanges, placeSuggestion, plainPassage, relocate, retext, similarity, splitChange, stable, suggestionParts, toPassage, tokenHunks, withTokens,
  type Passage, type ProposedChange, type SerializedNode, type SuggestionContent, type SuggestionPlace, type WordPart
} from "@byline/editor/passages";
import { and, asc, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { APIError, type PayloadRequest } from "payload";
import { relationId } from "../access/user";
import { actorFor, attributionData } from "../activity/attribution";
import { collabRoleFor } from "../collab/access";
import { collaborationReached, writingTogether } from "../collab/settings";
import { activeDocument, collabDb, notifyNews, type Drizzle } from "../collab/db";
import { latestVersionId, openStoryDocument } from "../collab/document";
import type { CollabRole } from "../collab/protocol";
import { inTransaction, lockRow } from "../db/locks";
import { writerIds } from "../newsroom/attention";
import { notify } from "../newsroom/notifications";
import { loadPeople, planFor, type ScreenContext } from "../newsroom/screen-models";
import { recordStoryActivity } from "../newsroom/story-activity";
import { storyChangesets, storySuggestions, type SuggestionStatus } from "./db";
import { changeDraft, readDraft, storedPassageId, type DraftState } from "./draft";
import { credits, type Credit } from "./people";

/**
 * Suggested changes (docs/collaborative-writing.md#suggesting). They are
 * records beside the article, never part of it: publishing, previews and
 * snapshots can't contain one. The server decides who may suggest and who may
 * accept, places every accepted change itself on the draft as it is then, and
 * marks a change that no longer fits as conflicted instead of guessing.
 */

export type SuggestionRow = typeof storySuggestions.$inferSelect;
const LIMITS = { pendingPerPerson: 400, perRequest: 200, nodeBytes: 60_000, note: 2000 };

export type SuggestionView = {
  id: number;
  status: SuggestionStatus;
  reason: SuggestionRow["reason"];
  kind: SuggestionContent["kind"];
  /** Whether the ids below belong to the draft that is open now. */
  generation: string;
  passages: string[];
  after: string | null;
  base: SerializedNode[];
  proposed: SerializedNode[];
  parts: WordPart[];
  where: string;
  note: string | null;
  author: Credit;
  createdAt: string;
  updatedAt: string;
  changeset: { id: number; title: string; note: string | null } | null;
  decided: { by: Credit; at: string; version: number | null } | null;
  can: { decide: boolean; edit: boolean };
};

export async function draftAccess(ctx: ScreenContext, storyId: number, need: "read" | "suggest" | "write" = "read"): Promise<CollabRole> {
  const role = await collabRoleFor(ctx.req, storyId);
  if (!role) throw new APIError("You don't have access to this story's draft.", 403);
  if (need === "write" && role !== "write") throw new APIError("Only people who can edit this story can decide on suggestions.", 403);
  if (need === "suggest" && role === "view") throw new APIError("You can read this draft but not suggest changes to it.", 403);
  return role;
}

async function rows(db: Drizzle, storyId: number, where?: ReturnType<typeof and>) {
  return db.select().from(storySuggestions).where(and(eq(storySuggestions.storyId, storyId), where)).orderBy(asc(storySuggestions.id));
}

async function views(ctx: ScreenContext, list: readonly SuggestionRow[], role: CollabRole): Promise<SuggestionView[]> {
  const db = await collabDb(ctx.req.payload, ctx.req);
  const setIds = [...new Set(list.map((row) => row.changesetId).filter((id): id is number => id !== null))];
  const sets = setIds.length ? await db.select().from(storyChangesets).where(inArray(storyChangesets.id, setIds)) : [];
  const credit = await credits(ctx, list.flatMap((row) => [row.author, row.decidedBy]));
  return list.map((row) => {
    const set = sets.find((entry) => entry.id === row.changesetId);
    const open = row.status === "pending" || row.status === "conflicted";
    const first = row.base[0] ?? row.proposed[0];
    return {
      id: row.id, status: row.status, reason: row.reason, kind: row.kind, generation: row.generation, passages: row.passages, after: row.after, base: row.base, proposed: row.proposed,
      parts: suggestionParts(row), where: first ? passageLabel(toPassage(first)) : "Passage", note: row.note,
      author: credit(row.author, row.origin, row.application), createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      changeset: set ? { id: set.id, title: set.title, note: set.note } : null,
      decided: row.decidedAt ? { by: credit(row.decidedBy, row.decidedApplication ? "integration" : "direct", row.decidedApplication), at: row.decidedAt.toISOString(), version: row.decidedVersion } : null,
      can: { decide: open && role === "write", edit: open && row.author === Number(ctx.user.id) }
    };
  });
}

/** Open suggestions, plus the most recent decided ones when asked. */
export async function storySuggestionList(ctx: ScreenContext, storyId: number, input: { status?: string | null } = {}) {
  const role = await draftAccess(ctx, storyId);
  const db = await collabDb(ctx.req.payload, ctx.req);
  const open = await rows(db, storyId, inArray(storySuggestions.status, ["pending", "conflicted"]));
  const decided = input.status === "all"
    ? await db.select().from(storySuggestions).where(and(eq(storySuggestions.storyId, storyId), inArray(storySuggestions.status, ["accepted", "rejected", "withdrawn"]))).orderBy(desc(storySuggestions.updatedAt)).limit(200)
    : [];
  return { role, suggestions: await views(ctx, [...open, ...decided], role), open: open.length };
}

/** How many changes are waiting, for the header, the publish check and planning. */
export async function openSuggestionCount(req: PayloadRequest, storyId: number): Promise<number> {
  const db = await collabDb(req.payload, req);
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(storySuggestions).where(and(eq(storySuggestions.storyId, storyId), inArray(storySuggestions.status, ["pending", "conflicted"])));
  return row?.count ?? 0;
}

/* ------------------------------------------------------------- what may be proposed */

const SHELL = new Set(["type", "version", "direction", "format", "indent", "textFormat", "textStyle", "tag", "listType", "start", "children"]);

/** A proposed passage, reduced to what a suggestion may hold. Anything else is refused, never silently dropped. */
function checkNodes(value: unknown, original: readonly SerializedNode[]): SerializedNode[] {
  if (!Array.isArray(value) || value.length > 60) throw new APIError("Suggest fewer passages at a time.", 400);
  const inline = new Set(original.flatMap((node) => toPassage(node).tokens).map((token) => token.atom).filter((atom) => atom !== null));
  return value.map((node) => {
    if (!node || typeof node !== "object" || JSON.stringify(node).length > LIMITS.nodeBytes) throw new APIError("That passage is too long to suggest.", 413);
    const passage = toPassage(node as SerializedNode);
    if (!isTextPassage(passage) || Object.keys(node).some((key) => !SHELL.has(key))) throw new APIError("Photos, embeds and other blocks can't be suggested yet. Switch to Writing to change them, or leave a comment.", 422);
    for (const token of passage.tokens) {
      if (token.atom !== null && !inline.has(token.atom) && !/"type":"(?:linebreak|tab)"/.test(token.atom)) throw new APIError("That passage has something in it that can't be suggested.", 422);
      if (token.link !== null && !safeLink(token.link)) throw new APIError("That link can't be suggested.", 422);
      if (token.style) throw new APIError("That formatting can't be suggested.", 422);
    }
    return withTokens(passage, passage.tokens).node;
  });
}

function safeLink(link: string): boolean {
  const fields = (JSON.parse(link) as { fields?: { linkType?: string; url?: unknown } }).fields;
  if (!fields) return false;
  return fields.linkType === "internal" || (typeof fields.url === "string" && /^(?:https?:|mailto:|tel:|\/|#)/i.test(fields.url.trim()));
}

export type NotedChange = ProposedChange & { note?: string | null };

/** The change as it applies to the draft now: its originals are what the draft says, whatever the client believed. */
function settleOnDraft(draft: DraftState, change: NotedChange): { content: SuggestionContent; place: SuggestionPlace; conflict: SuggestionRow["reason"] } {
  const base = checkNodes(change.base, change.base);
  const proposed = checkNodes(change.proposed, base);
  if (!base.length && !proposed.length) throw new APIError("There is no change to suggest.", 400);
  const place = { passages: base.length ? change.passages.map(String).slice(0, 60) : [], after: base.length ? null : change.after === null ? null : String(change.after) };
  const kind = base.length === 1 && proposed.length === 1 ? splitChange(toPassage(base[0]!), toPassage(proposed[0]!))[0]?.kind ?? "replace" : kindOfChange(base.map(toPassage), proposed.map(toPassage));
  const spot = placeSuggestion(draft.passages, place, { base, proposed });
  if (!spot.ok) return { content: { kind, base, proposed }, place, conflict: spot.reason };
  const current = draft.passages.slice(spot.index, spot.index + spot.remove).map((entry) => entry.passage.node);
  return { content: { kind, base: current, proposed: spot.insert.map((entry) => entry.node) }, place, conflict: null };
}

const afterNode = (draft: DraftState, after: string | null) => (after === null ? null : draft.passages.find((entry) => entry.id === after)?.passage.node ?? null);
const said = (nodes: readonly SerializedNode[]) => stable(nodes.map((node) => toPassage(node).key));
const samePlace = (row: Pick<SuggestionRow, "passages" | "after">, place: SuggestionPlace) => stable([row.passages, row.after]) === stable([place.passages, place.after]);
/** Where in its passage a change is, to recognize it after more typing. */
function spotIn(content: Pick<SuggestionContent, "base" | "proposed">): number {
  if (content.base.length !== 1 || content.proposed.length !== 1) return 0;
  return tokenHunks(toPassage(content.base[0]!).tokens, toPassage(content.proposed[0]!).tokens)[0]?.start ?? 0;
}

async function requireShared(ctx: ScreenContext, storyId: number) {
  if (!(await activeDocument(await collabDb(ctx.req.payload, ctx.req), storyId))) throw new APIError("Suggestions need this story to be written together. Turn on writing together first.", 409, { code: "not_shared" }, true);
}

async function openDraft(ctx: ScreenContext, storyId: number): Promise<DraftState> {
  await requireShared(ctx, storyId);
  return readDraft(ctx.req, storyId);
}

/* ----------------------------------------------------------------- suggesting mode */

/**
 * Save what one person is suggesting, as they type. `changes` is everything
 * they currently suggest in the open draft: ones already stored keep their id
 * (and their discussion), new ones are added, and ones no longer there are
 * withdrawn. `ids` answers in the same order, null for one that was decided in
 * the meantime: `decided` says how, so their editor can catch up.
 */
export async function saveOwnSuggestions(ctx: ScreenContext, storyId: number, input: { generation?: unknown; changes?: unknown }) {
  const role = await draftAccess(ctx, storyId, "suggest");
  const changes = Array.isArray(input.changes) ? input.changes as ProposedChange[] : null;
  if (!changes || changes.some((change) => !change || typeof change !== "object" || !Array.isArray(change.passages))) throw new APIError("Those suggestions couldn't be read.", 400);
  if (changes.length > LIMITS.pendingPerPerson) throw new APIError("That is too many separate suggestions for one story. Finish some first.", 413);
  const actor = Number(ctx.user.id);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    const draft = await openDraft(ctx, storyId);
    if (input.generation !== draft.generation) throw new APIError("This draft was replaced. Reload to keep suggesting.", 409);
    const db = await collabDb(ctx.req.payload, ctx.req);
    const mine = await rows(db, storyId, and(eq(storySuggestions.author, actor), eq(storySuggestions.status, "pending"), eq(storySuggestions.origin, "direct"), sql`${storySuggestions.changesetId} is null`, eq(storySuggestions.generation, draft.generation!)));
    const version = await latestVersionId(ctx.req, storyId);
    const left = [...mine];
    const now = new Date();
    // What this person suggested and someone just decided, or that no longer fits: never stored a second time.
    const recent = await rows(db, storyId, and(eq(storySuggestions.author, actor), inArray(storySuggestions.status, ["accepted", "rejected", "conflicted"]), eq(storySuggestions.generation, draft.generation!), gt(storySuggestions.updatedAt, new Date(now.getTime() - 60 * 60_000))));
    const ids: Array<number | null> = [];
    const decided: Array<{ index: number; status: SuggestionStatus }> = [];
    const saved: number[] = [];
    let touched = false;
    for (const [index, change] of changes.entries()) {
      const { content, place, conflict } = settleOnDraft(draft, change);
      const twin = recent.find((row) => samePlace(row, place) && said(row.proposed) === said(change.proposed) && said(row.base) === said(change.base));
      if (twin || said(content.base) === said(content.proposed)) {
        if (twin && twin.status !== "conflicted") decided.push({ index, status: twin.status });
        ids.push(twin?.status === "conflicted" ? twin.id : null);
        continue;
      }
      const at = spotIn(content);
      // The nearest of this person's suggestions in the same place is the one they kept typing in.
      const known = left.filter((row) => samePlace(row, place) && row.base.length === content.base.length && row.proposed.length === content.proposed.length)
        .map((row) => ({ row, distance: Math.abs(spotIn(row) - at) })).sort((a, b) => a.distance - b.distance)[0];
      const values = { kind: content.kind, base: content.base, proposed: content.proposed, reason: conflict, status: conflict ? "conflicted" as const : "pending" as const, baseVersion: version, updatedAt: now };
      if (known) {
        left.splice(left.indexOf(known.row), 1);
        if (stable([known.row.base, known.row.proposed]) !== stable([content.base, content.proposed]) || conflict) touched = Boolean(await db.update(storySuggestions).set(values).where(eq(storySuggestions.id, known.row.id)));
        saved.push(known.row.id);
        ids.push(known.row.id);
      } else {
        const [row] = await db.insert(storySuggestions).values({ ...values, storyId, generation: draft.generation!, passages: place.passages, after: place.after, afterNode: afterNode(draft, place.after), author: actor, ...attributionData(ctx.req) as { origin: "direct" } }).returning({ id: storySuggestions.id });
        touched = true;
        saved.push(row!.id);
        ids.push(row!.id);
      }
    }
    await withdrawOrForget(ctx, db, storyId, left, now);
    if (saved.length && !mine.length) await announce(ctx, storyId, null);
    // Only when something did change: hearing about it is what makes a browser ask again.
    if (touched || left.length) await tellWriters(ctx, storyId);
    return { ids, decided, suggestions: await views(ctx, await rows(db, storyId, inArray(storySuggestions.status, ["pending", "conflicted"])), role) };
  });
}

/** Typing something and deleting it again leaves no trace; a suggestion others may have seen is kept as withdrawn. */
async function withdrawOrForget(ctx: ScreenContext, db: Drizzle, storyId: number, list: readonly SuggestionRow[], now: Date) {
  if (!list.length) return;
  const discussed = await ctx.req.payload.find({ collection: "story-notes", where: { and: [{ story: { equals: storyId } }, { suggestion: { in: list.map((row) => row.id) } }] }, pagination: false, depth: 0, overrideAccess: true, req: ctx.req, select: { suggestion: true } });
  const kept = new Set(discussed.docs.map((note) => Number(note.suggestion)));
  const forget = list.filter((row) => !kept.has(row.id) && now.getTime() - row.createdAt.getTime() < 10 * 60_000).map((row) => row.id);
  const withdraw = list.filter((row) => !forget.includes(row.id)).map((row) => row.id);
  if (forget.length) await db.delete(storySuggestions).where(inArray(storySuggestions.id, forget));
  if (withdraw.length) await db.update(storySuggestions).set({ status: "withdrawn", updatedAt: now, decidedBy: Number(ctx.user.id), decidedAt: now }).where(inArray(storySuggestions.id, withdraw));
}

/** Everyone with this draft open reads the suggestions again. */
export async function tellWriters(ctx: Pick<ScreenContext, "req">, storyId: number) {
  await notifyNews(await collabDb(ctx.req.payload, ctx.req), storyId, "suggestions");
}

/** Tell the people who can act, once per person, story and day: not once per phrase. */
async function announce(ctx: ScreenContext, storyId: number, title: string | null) {
  await recordStoryActivity(ctx.req, storyId, "suggestions-made");
  await notify(ctx.req, {
    kind: "suggestions", story: storyId, detail: title ?? undefined, data: { tab: "suggestions" }, dedupe: `suggestions:${storyId}:${actorFor(ctx.req)}:${title ?? ""}:${ctx.now.toISOString().slice(0, 10)}`,
    recipients: async () => {
      const [people, story, plan] = await Promise.all([loadPeople(ctx), ctx.req.payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true, req: ctx.req }), planFor(ctx, storyId)]);
      return [...writerIds(people, story, plan), relationId(plan.editor)];
    }
  });
}

/* --------------------------------------------------------------------- changesets */

export type PassageEdit =
  | { passage: string; original: string; text: string; note?: string | null }
  | { passage: string; original: string; remove: true; note?: string | null }
  | { after: string | null; insert: string; type?: "paragraph" | "heading" | "quote"; note?: string | null };

/** The passage an app means. One it read before the story was opened for writing together is still the same passage if it says the same. */
function passageNamed(draft: DraftState, id: string) {
  const found = draft.passages.find((entry) => entry.id === id);
  if (found) return found;
  const [, index, digest] = /^v:(\d+):([a-f0-9]+)$/.exec(id) ?? [];
  const entry = index === undefined ? undefined : draft.passages[Number(index)];
  return entry && storedPassageId(Number(index), entry.passage) === `v:${index}:${digest}` ? entry : undefined;
}

/** Read an app's targeted edit against the draft. The original text has to be exactly what is there. */
export function editToChange(draft: DraftState, edit: PassageEdit): NotedChange {
  if ("insert" in edit) {
    const after = edit.after === null ? null : passageNamed(draft, edit.after);
    if (after === undefined) throw new APIError(`Passage ${edit.after} isn't in this draft. Read it again.`, 409, { code: "missing_passage", passage: edit.after }, true);
    return { passages: [], after: after?.id ?? null, base: [], proposed: edit.insert.split(/\n{2,}/).filter((part) => part.trim()).map((part) => plainPassage(part.trim(), edit.type ?? "paragraph").node), note: edit.note };
  }
  const entry = passageNamed(draft, edit.passage);
  if (!entry) throw new APIError(`Passage ${edit.passage} isn't in this draft. Read it again.`, 409, { code: "missing_passage", passage: edit.passage }, true);
  if (!isTextPassage(entry.passage)) throw new APIError("Photos, embeds and other blocks can't be changed this way.", 422, { code: "block", passage: edit.passage }, true);
  if (entry.passage.text !== edit.original) throw new APIError("That passage says something else now. Read it again.", 409, { code: "original_changed", passage: edit.passage, current: entry.passage.text }, true);
  if ("remove" in edit) return { passages: [entry.id], after: null, base: [entry.passage.node], proposed: [], note: edit.note };
  return { passages: [entry.id], after: null, base: [entry.passage.node], proposed: [retext(entry.passage, edit.text).node], note: edit.note };
}

const staleRevision = (draft: DraftState, doing: string) => new APIError(`The draft changed. Read it again before ${doing}.`, 409, { code: "stale_revision", revision: draft.revision }, true);

/** Change exactly these passages in the draft itself, all of them or none. For people who may write in it, through an app. */
export async function editPassages(ctx: ScreenContext, storyId: number, input: { edits: PassageEdit[]; expectedRevision?: string }) {
  await draftAccess(ctx, storyId, "write");
  if (!input.edits.length || input.edits.length > LIMITS.perRequest) throw new APIError("Give between 1 and 200 edits.", 400);
  return inTransaction(ctx.req, async () => {
    const result = await changeDraft(ctx.req, storyId, (draft) => {
      if (input.expectedRevision && input.expectedRevision !== draft.revision) throw staleRevision(draft, "editing");
      const placed = placeChanges(draft.passages, input.edits.map((edit) => { const { content, place } = settleOnDraft(draft, editToChange(draft, edit)); return { ...place, base: content.base, proposed: content.proposed }; }));
      const failed = placed.outcomes.findIndex((outcome) => !outcome.ok);
      if (failed !== -1) throw new APIError("Two of those edits change the same words. Make them one edit.", 409, { code: "overlapping_edits", edit: failed }, true);
      return { passages: placed.copy.map((entry) => ({ from: entry.from, node: entry.passage.node })) };
    });
    if (result.changed) await followMoves(await collabDb(ctx.req.payload, ctx.req), storyId, result.moved);
    return { changed: result.changed, versionId: result.version, revision: result.after.revision };
  });
}

/** Several suggestions with one purpose, reviewed together. */
export async function createChangeset(ctx: ScreenContext, storyId: number, input: { title: string; note?: string | null; edits: PassageEdit[]; expectedRevision?: string }) {
  const role = await draftAccess(ctx, storyId, "suggest");
  const title = input.title.trim().slice(0, 200);
  if (!title || !input.edits.length || input.edits.length > LIMITS.perRequest) throw new APIError("Give the changes a name and between 1 and 200 edits.", 400);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    const db = await collabDb(ctx.req.payload, ctx.req);
    // An app may suggest before anyone has opened the story in a newsroom where every story is shared.
    if (!(await activeDocument(db, storyId)) && (await writingTogether(ctx.req)).mode === "on" && await collaborationReached(ctx.req)) await openStoryDocument(ctx.req, storyId);
    const draft = await openDraft(ctx, storyId);
    if (input.expectedRevision && input.expectedRevision !== draft.revision) throw staleRevision(draft, "suggesting changes");
    const changes = input.edits.map((edit) => settleOnDraft(draft, editToChange(draft, edit)));
    const version = await latestVersionId(ctx.req, storyId);
    const by = { author: actorFor(ctx.req), ...attributionData(ctx.req) as { origin: "direct" } };
    const [set] = await db.insert(storyChangesets).values({ storyId, title, note: input.note?.trim().slice(0, LIMITS.note) || null, baseVersion: version, ...by }).returning();
    // One suggestion per phrase, so part of a set can be taken.
    const parts = changes.flatMap(({ content, place }, index) => (content.base.length === 1 && content.proposed.length === 1
      ? splitChange(toPassage(content.base[0]!), toPassage(content.proposed[0]!)).map((part) => ({ part, place, note: input.edits[index]!.note }))
      : [{ part: content, place, note: input.edits[index]!.note }]));
    if (!parts.length) throw new APIError("Those edits don't change anything.", 400);
    const inserted = await db.insert(storySuggestions).values(parts.map(({ part, place, note }) => ({
      storyId, changesetId: set!.id, generation: draft.generation!, passages: place.passages, after: place.after, afterNode: afterNode(draft, place.after),
      kind: part.kind, base: part.base, proposed: part.proposed, baseVersion: version, note: note?.trim().slice(0, LIMITS.note) || null, ...by
    }))).returning();
    await announce(ctx, storyId, title);
    await tellWriters(ctx, storyId);
    return { changeset: { id: set!.id, title }, suggestions: await views(ctx, inserted, role) };
  });
}

/** Explain a suggestion, or change the explanation. */
export async function noteSuggestion(ctx: ScreenContext, storyId: number, id: number, note: unknown) {
  const role = await draftAccess(ctx, storyId, "suggest");
  const db = await collabDb(ctx.req.payload, ctx.req);
  const [row] = await db.update(storySuggestions).set({ note: typeof note === "string" ? note.trim().slice(0, LIMITS.note) || null : null, updatedAt: new Date() })
    .where(and(eq(storySuggestions.id, id), eq(storySuggestions.storyId, storyId), eq(storySuggestions.author, Number(ctx.user.id)), inArray(storySuggestions.status, ["pending", "conflicted"]))).returning();
  if (!row) throw new APIError("Only its author can explain an open suggestion.", 403);
  await tellWriters(ctx, storyId);
  return (await views(ctx, [row], role))[0]!;
}

/* ----------------------------------------------------------------------- deciding */

export type Decision = "accept" | "reject" | "withdraw";
export type DecisionOutcome = { id: number; result: "accepted" | "rejected" | "withdrawn" | "conflicted" | "already"; reason?: SuggestionRow["reason"] };
export type DecisionResult = { outcomes: DecisionOutcome[]; version: number | null; preview: boolean; revision: string | null };

/** A suggestion's place in this draft: its own ids, or the same passages found again in a replaced one. */
function placeNow(draft: DraftState, row: SuggestionRow): SuggestionPlace | null {
  if (row.generation === draft.generation) return { passages: row.passages, after: row.after };
  return relocate(draft.passages, row, row.afterNode);
}

/**
 * Accept, turn down or withdraw suggestions. Accepting places each on the
 * draft as it is now, in one transaction with recording it; those that no
 * longer fit are marked as conflicted and change nothing. Deciding again on
 * something already decided does nothing. `preview` says what would happen.
 */
export async function decideSuggestions(ctx: ScreenContext, storyId: number, input: { ids?: unknown; decision?: unknown; preview?: unknown; expectedRevision?: unknown }): Promise<DecisionResult> {
  const decision = input.decision as Decision;
  if (!["accept", "reject", "withdraw"].includes(decision)) throw new APIError("Choose accept, reject or withdraw.", 400);
  const ids = Array.isArray(input.ids) ? [...new Set(input.ids.map(Number))].filter((id) => Number.isSafeInteger(id) && id > 0) : [];
  if (!ids.length || ids.length > LIMITS.pendingPerPerson) throw new APIError("Choose which suggestions.", 400);
  await draftAccess(ctx, storyId, decision === "withdraw" ? "suggest" : "write");
  const preview = input.preview === true;
  const actor = Number(ctx.user.id);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    const db = await collabDb(ctx.req.payload, ctx.req);
    const list = (await rows(db, storyId, inArray(storySuggestions.id, ids)));
    if (list.length !== ids.length) throw new APIError("Some of those suggestions are gone. Reload and try again.", 404);
    if (decision === "withdraw" && list.some((row) => row.author !== actor)) throw new APIError("Only its author can withdraw a suggestion.", 403);
    const outcomes: DecisionOutcome[] = list.filter((row) => row.status !== "pending" && row.status !== "conflicted").map((row) => ({ id: row.id, result: "already" }));
    const open = list.filter((row) => row.status === "pending" || row.status === "conflicted");
    const now = new Date();
    const by = { decidedBy: actor, decidedAt: now, updatedAt: now, decidedApplication: (attributionData(ctx.req) as { application?: unknown }).application ?? null };

    if (decision !== "accept") {
      const status = decision === "reject" ? "rejected" as const : "withdrawn" as const;
      if (open.length && !preview) {
        await db.update(storySuggestions).set({ status, ...by }).where(inArray(storySuggestions.id, open.map((row) => row.id)));
        if (decision === "reject") {
          await recordStoryActivity(ctx.req, storyId, "suggestions-rejected");
          await tellAuthors(ctx, storyId, open, "rejected");
        }
        await tellWriters(ctx, storyId);
      }
      return { outcomes: [...outcomes, ...open.map((row): DecisionOutcome => ({ id: row.id, result: status }))], version: null, preview, revision: null };
    }

    if (!open.length) return { outcomes, version: null, preview, revision: null };
    const accepted: SuggestionRow[] = [];
    const authors: number[] = [];
    const plan = (draft: DraftState) => {
      if (input.expectedRevision !== undefined && input.expectedRevision !== draft.revision) throw new APIError("The draft changed. Look at it again before accepting.", 409, { code: "stale_revision", revision: draft.revision }, true);
      const placed = placeChanges(draft.passages, open.map((row) => { const place = placeNow(draft, row); return place && { ...place, base: row.base, proposed: row.proposed }; }));
      placed.outcomes.forEach((outcome, index) => {
        const row = open[index]!;
        if (!outcome.ok) { outcomes.push({ id: row.id, result: "conflicted", reason: outcome.reason }); return; }
        accepted.push(row);
        if (row.author !== null && !authors.includes(row.author)) authors.push(row.author);
        outcomes.push({ id: row.id, result: "accepted" });
      });
      return placed.copy;
    };
    if (preview) {
      const draft = await openDraft(ctx, storyId);
      plan(draft);
      return { outcomes, version: null, preview, revision: draft.revision };
    }
    await requireShared(ctx, storyId);
    const result = await changeDraft(ctx.req, storyId, (draft) => {
      const working = plan(draft);
      return accepted.length ? { passages: working.map((entry) => ({ from: entry.from, node: entry.passage.node })) } : null;
    }, { authors });
    if (accepted.length) {
      await db.update(storySuggestions).set({ status: "accepted", reason: null, decidedVersion: result.version, ...by }).where(inArray(storySuggestions.id, accepted.map((row) => row.id)));
      await followMoves(db, storyId, result.moved);
      await recordStoryActivity(ctx.req, storyId, "suggestions-accepted");
    }
    for (const outcome of outcomes) if (outcome.result === "conflicted") await db.update(storySuggestions).set({ status: "conflicted", reason: outcome.reason ?? null, updatedAt: now }).where(eq(storySuggestions.id, outcome.id));
    await tellAuthors(ctx, storyId, accepted, "accepted");
    await tellWriters(ctx, storyId);
    return { outcomes, version: result.version, preview, revision: result.after.revision };
  });
}

/** A passage that had to be replaced to change shape has a new id; what others said about it follows. */
export async function followMoves(db: Drizzle, storyId: number, moved: Record<string, string>) {
  if (!Object.keys(moved).length) return;
  for (const row of await rows(db, storyId, inArray(storySuggestions.status, ["pending", "conflicted"]))) {
    const passages = row.passages.map((id) => moved[id] ?? id);
    const after = row.after === null ? null : moved[row.after] ?? row.after;
    if (stable([passages, after]) !== stable([row.passages, row.after])) await db.update(storySuggestions).set({ passages, after }).where(eq(storySuggestions.id, row.id));
  }
}

async function tellAuthors(ctx: ScreenContext, storyId: number, list: readonly SuggestionRow[], detail: "accepted" | "rejected") {
  const authors = [...new Set(list.filter((row) => row.origin === "direct").map((row) => row.author).filter((id): id is number => id !== null))];
  if (authors.length) await notify(ctx.req, { kind: "suggestionDecisions", recipients: authors, story: storyId, detail, data: { tab: "suggestions" }, dedupe: `decision:${storyId}:${detail}:${ctx.now.toISOString().slice(0, 13)}` });
}

/** A suggestion that no longer fits, beside what it was made to and the passages it could belong in now, likeliest first. */
export async function suggestionConflict(ctx: ScreenContext, storyId: number, id: number) {
  await draftAccess(ctx, storyId, "write");
  const db = await collabDb(ctx.req.payload, ctx.req);
  const [row] = await rows(db, storyId, eq(storySuggestions.id, id));
  if (!row || (row.status !== "conflicted" && row.status !== "pending")) throw new APIError("That suggestion was already decided.", 409);
  const draft = await openDraft(ctx, storyId);
  const text = (nodes: readonly SerializedNode[]) => nodes.map((node) => toPassage(node).text).join("\n\n");
  const base = row.base.map(toPassage);
  const passages = draft.passages.filter((entry) => isTextPassage(entry.passage)).map((entry) => ({
    id: entry.id, label: passageLabel(entry.passage), text: entry.passage.text,
    likeness: row.passages.includes(entry.id) && row.generation === draft.generation ? 2 : base[0] ? similarity(base[0].text, entry.passage.text) : 0
  }));
  const best = passages.reduce<(typeof passages)[number] | null>((found, entry) => (entry.likeness > (found?.likeness ?? 0.3) ? entry : found), null);
  return { id, original: text(row.base), proposed: text(row.proposed), reason: row.reason, author: (await views(ctx, [row], "write"))[0]!.author, passage: best?.id ?? null, passages: passages.map(({ likeness: _, ...entry }) => entry) };
}

/** Settle a conflicted suggestion: put its version of the passage in, or a version combining both. */
export async function settleSuggestion(ctx: ScreenContext, storyId: number, id: number, input: { use?: unknown; text?: unknown; passage?: unknown; current?: unknown }) {
  await draftAccess(ctx, storyId, "write");
  if (input.use !== "proposed" && !(input.use === "text" && typeof input.text === "string" && input.text.trim())) throw new APIError("Choose the suggested version, or write one.", 400);
  return inTransaction(ctx.req, async () => {
    await lockRow(ctx.req, "stories", storyId);
    const db = await collabDb(ctx.req.payload, ctx.req);
    const [row] = await rows(db, storyId, eq(storySuggestions.id, id));
    if (!row || (row.status !== "conflicted" && row.status !== "pending")) throw new APIError("That suggestion was already decided.", 409);
    await requireShared(ctx, storyId);
    const result = await changeDraft(ctx.req, storyId, (draft) => {
      const at = typeof input.passage === "string" ? draft.passages.findIndex((entry) => entry.id === input.passage) : -1;
      const existing = draft.passages[at]?.passage;
      if (!existing || !isTextPassage(existing)) throw new APIError("Choose the passage this belongs in.", 409);
      if (existing.text !== input.current) throw new APIError("That passage changed while you were deciding. Look at it again.", 409, { code: "original_changed", current: existing.text }, true);
      const proposed = row.proposed.map(toPassage);
      const next: Passage[] = input.use === "text" ? [retext(existing, String(input.text).trim())] : proposed;
      return { passages: draft.passages.flatMap((entry, from) => (from === at ? next.map((passage, index) => ({ from: index === 0 ? from : null, node: passage.node })) : [{ from, node: entry.passage.node }])) };
    }, { authors: row.author ? [row.author] : [] });
    const now = new Date();
    await db.update(storySuggestions).set({ status: "accepted", reason: null, decidedBy: Number(ctx.user.id), decidedAt: now, updatedAt: now, decidedVersion: result.version }).where(eq(storySuggestions.id, id));
    await followMoves(db, storyId, result.moved);
    await recordStoryActivity(ctx.req, storyId, "conflict-resolved");
    await tellAuthors(ctx, storyId, [row], "accepted");
    await tellWriters(ctx, storyId);
    return { id, version: result.version };
  });
}

/** A permanently deleted Story takes its suggestions with it. */
export async function deleteStorySuggestions(db: Drizzle, storyId: number) {
  await db.delete(storySuggestions).where(eq(storySuggestions.storyId, storyId));
  await db.delete(storyChangesets).where(eq(storyChangesets.storyId, storyId));
}
