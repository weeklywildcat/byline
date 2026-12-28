import { passageLabel } from "@byline/editor/passages";
import { APIError } from "payload";
import { z } from "zod";
import { collaborationReached, writingTogether } from "../collab/settings";
import { activeDocument, collabDb } from "../collab/db";
import { LIMITS } from "../domain/vocabulary";
import type { ScreenContext } from "../newsroom/screen-models";
import { compareDrafts, type PassageView } from "../writing/compare";
import { readDraft } from "../writing/draft";
import { createChangeset, decideSuggestions, draftAccess, editPassages, storySuggestionList, type PassageEdit, type SuggestionView } from "../writing/suggestions";
import { refuseOpenEditor } from "./editorial";
import { id, line, requestId } from "./write-tools";

/**
 * Precise work on an article's words (docs/collaborative-writing.md#connected-apps):
 * passages with stable ids, comparisons, suggestions, and edits that name the
 * exact words they replace. They work on the accepted draft, shared or not,
 * and never publish. Receipts hold ids and revisions, never the text.
 */
const TEXT = 4000;
const passageId = z.string().min(1).max(60).describe("Passage ID from story_passages_get.");
const passageRevision = z.string().regex(/^[a-f0-9]{8,64}$/).describe("Revision returned by story_passages_get.");
const note = z.string().trim().max(2000).optional().describe("Why, in a sentence, for the people reviewing it.");
const original = z.string().max(20_000).describe("Exactly what the passage says now, from story_passages_get. The edit is refused if it says anything else.");
const edit = z.union([
  z.strictObject({ passage: passageId, original, text: z.string().trim().min(1).max(10_000).describe("The whole passage as it should read. Formatting and links on unchanged words stay."), note }),
  z.strictObject({ passage: passageId, original, remove: z.literal(true), note }),
  z.strictObject({ after: passageId.nullable().describe("The passage to insert after, or null for the start."), insert: z.string().trim().min(1).max(10_000).describe("Plain text; a blank line starts another passage."), type: z.enum(["paragraph", "heading", "quote"]).optional(), note })
]);
const edits = z.array(edit).min(1).max(100);
const ref = z.string().regex(/^(?:current|published|alt:[1-9]\d{0,9}|[1-9]\d{0,9})$/).describe("current, published, a version ID from story_history_list, or alt:<id> for an alternative draft.");
const story = { storyId: id };
const cut = (value: string) => (value.length > TEXT ? { text: value.slice(0, TEXT), truncated: true } : { text: value });
const side = (view: PassageView | null) => view && { type: view.label, ...cut(view.text) };

export const passagesInput = z.strictObject({ ...story, offset: z.number().int().min(0).max(10_000).default(0), limit: z.number().int().min(1).max(200).default(100) });
export async function passagesGet(ctx: ScreenContext, input: z.output<typeof passagesInput>) {
  const role = await draftAccess(ctx, input.storyId);
  const draft = await readDraft(ctx.req, input.storyId);
  const page = draft.passages.slice(input.offset, input.offset + input.limit);
  return {
    storyId: input.storyId, revision: draft.revision, writtenTogether: draft.shared,
    canEdit: role === "write", canSuggest: role !== "view" && (draft.shared || ((await writingTogether(ctx.req)).mode === "on" && await collaborationReached(ctx.req))),
    headline: draft.fields.headline ?? null, deck: draft.fields.deck ?? null, total: draft.passages.length, hasMore: input.offset + page.length < draft.passages.length,
    // Text is whole here, never cut: an edit has to quote it exactly.
    passages: page.map(({ id: passage, passage: said }) => ({ id: passage, type: passageLabel(said), text: said.text, editable: said.kind !== "block" }))
  };
}

export const compareInput = z.strictObject({ ...story, from: ref, to: ref, page: z.number().int().min(1).max(100).default(1) });
export async function versionsCompare(ctx: ScreenContext, input: z.output<typeof compareInput>) {
  const compared = await compareDrafts(ctx, input.storyId, input);
  const changed = compared.rows.filter((row) => row.change !== "same");
  const size = 50;
  return {
    storyId: input.storyId, from: compared.from, to: compared.to, counts: compared.counts,
    fields: compared.fields.map(({ field, label, before, after }) => ({ field, label, before: brief(before), after: brief(after) })),
    passages: changed.slice((input.page - 1) * size, input.page * size).map((row) => ({ change: row.change, before: side(row.before), after: side(row.after), notes: row.notes })),
    hasMore: changed.length > input.page * size
  };
}
const brief = (value: unknown) => (typeof value === "string" ? value.slice(0, TEXT) : value ?? null);

export const suggestionsInput = z.strictObject({ ...story, status: z.enum(["open", "decided"]).default("open"), page: z.number().int().min(1).max(100).default(1) });
export async function suggestionsList(ctx: ScreenContext, input: z.output<typeof suggestionsInput>) {
  const { role, suggestions } = await storySuggestionList(ctx, input.storyId, { status: input.status === "decided" ? "all" : null });
  const open = (entry: SuggestionView) => entry.status === "pending" || entry.status === "conflicted";
  const list = suggestions.filter((entry) => open(entry) === (input.status === "open"));
  const size = 50;
  return {
    storyId: input.storyId, canDecide: role === "write", total: list.length, hasMore: list.length > input.page * size,
    suggestions: list.slice((input.page - 1) * size, input.page * size).map((entry) => ({
      id: entry.id, status: entry.status, reason: entry.reason, kind: entry.kind, passages: entry.passages, after: entry.after, where: entry.where,
      // As one line of words: [-taken out-] and {+put in+}.
      change: entry.parts.map((part) => (part.change === "added" ? `{+${part.text}+}` : part.change === "removed" ? `[-${part.text}-]` : part.text)).join("").slice(0, TEXT),
      note: entry.note, author: entry.author.name, app: entry.author.app, changeset: entry.changeset, createdAt: entry.createdAt,
      decided: entry.decided && { by: entry.decided.by.name, at: entry.decided.at }, canDecide: entry.can.decide
    }))
  };
}

export const suggestInput = z.strictObject({ requestId, ...story, title: line.max(Math.min(200, LIMITS.line)).describe("What the set of changes does, for the people reviewing it."), note, expectedRevision: passageRevision, edits });
export async function suggestChanges(ctx: ScreenContext, input: z.output<typeof suggestInput>) {
  const { changeset, suggestions } = await createChangeset(ctx, input.storyId, { title: input.title, note: input.note, edits: input.edits as PassageEdit[], expectedRevision: input.expectedRevision });
  return { storyId: input.storyId, changesetId: changeset.id, suggestionIds: suggestions.map((entry) => entry.id), draftChanged: false };
}

export const editInput = z.strictObject({ requestId, ...story, expectedRevision: passageRevision, edits });
export async function passagesEdit(ctx: ScreenContext, input: z.output<typeof editInput>) {
  await draftAccess(ctx, input.storyId, "write");
  // Outside a shared draft one browser owns the article while it is open there.
  if (!(await activeDocument(await collabDb(ctx.req.payload, ctx.req), input.storyId))) await refuseOpenEditor(ctx, input.storyId);
  const result = await editPassages(ctx, input.storyId, { edits: input.edits as PassageEdit[], expectedRevision: input.expectedRevision });
  return { storyId: input.storyId, ...result, savedAs: "draft" };
}

export const decideInput = z.strictObject({ requestId, ...story, ids: z.array(id).min(1).max(200), decision: z.enum(["accept", "reject", "withdraw"]), expectedRevision: passageRevision });
export async function suggestionsDecide(ctx: ScreenContext, input: z.output<typeof decideInput>) {
  await draftAccess(ctx, input.storyId, input.decision === "withdraw" ? "suggest" : "write");
  const current = await readDraft(ctx.req, input.storyId);
  if (current.revision !== input.expectedRevision) throw new APIError("The draft changed. Read it again before deciding.", 409, { code: "stale_revision", revision: current.revision }, true);
  const { outcomes, version, revision } = await decideSuggestions(ctx, input.storyId, input);
  return { storyId: input.storyId, outcomes, versionId: version, revision: revision ?? current.revision };
}
