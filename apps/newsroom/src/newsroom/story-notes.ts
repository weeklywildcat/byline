import { sql } from "@payloadcms/db-postgres";
import { attributionData, storedAttribution } from "../activity/attribution";
import { inTransaction } from "../db/locks";
import { recordActivity } from "./story-activity";
import type { ArticleNotesResponse, ArticleNotesSummary } from "@byline/newsroom-screens/story/notes-model";
import { APIError, commitTransaction, createLocalReq, initTransaction, killTransaction } from "payload";
import { collabRoleFor } from "../collab/access";
import { collabDb, notifyNews } from "../collab/db";
import { notify } from "./notifications";
import { scopeManages, scopeParticipates, storyScope } from "../access/story-context";
import { relationId, sameId } from "../access/user";
import { drizzleFor } from "../publication-media/state";
import { userAvatarUrls } from "./portraits";
import type { ScreenContext } from "./screen-models";

const read = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 });
async function authorize(ctx: ScreenContext, id: number) {
  const scope = await storyScope(ctx.req);
  const manager = scopeManages(scope, id);
  if (!manager && !scopeParticipates(scope, id)) throw new APIError("You are not part of this story.", 403);
  await ctx.req.payload.findByID({ collection: "stories", id, select: {}, ...read(ctx) });
  return manager;
}

export async function storyNoteSummary(ctx: ScreenContext, id: number): Promise<ArticleNotesSummary> {
  const { payload } = ctx.req;
  const story = { story: { equals: id } };
  const [open, resolved] = await Promise.all([
    payload.count({ collection: "story-notes", where: { and: [story, { resolved: { not_equals: true } }] }, ...read(ctx) }),
    payload.count({ collection: "story-notes", where: { and: [story, { resolved: { equals: true } }] }, ...read(ctx) })
  ]);
  return { kind: "story", available: true, canView: true, openCount: open.totalDocs, resolvedCount: resolved.totalDocs, editUrl: `${ctx.admin}/collections/stories/${id}?view=plan&section=activity` };
}

/** What a comment is about: words in the draft, a suggested change, or an alternative draft. */
export type NoteAnchor = { generation: string; passage: string; before: string; start: number; end: number; quote: string };
export type NoteFilter = { onDraft?: boolean };

function readAnchor(value: unknown): NoteAnchor | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const [start, end] = [Number(raw.start), Number(raw.end)];
  const before = typeof raw.before === "string" ? raw.before.slice(0, 20_000) : "";
  if (typeof raw.passage !== "string" || typeof raw.generation !== "string" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > before.length) throw new APIError("Select the words your comment is about.", 400);
  // The quote is what those offsets say, never what the browser claims it is.
  return { generation: raw.generation.slice(0, 36), passage: raw.passage.slice(0, 40), before, start, end, quote: before.slice(start, end).slice(0, 1000) };
}

const positive = (value: unknown) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

/** Tell the people named in a comment, if they can open the story it is on. Returns the ones who can't. */
async function tellMentioned(ctx: ScreenContext, id: number, noteId: number, value: unknown): Promise<string[]> {
  const wanted = Array.isArray(value) ? [...new Set(value.map(positive))].filter((user): user is number => user !== null && user !== Number(ctx.user.id)).slice(0, 20) : [];
  if (!wanted.length) return [];
  const { docs } = await ctx.req.payload.find({ collection: "users", where: { and: [{ id: { in: wanted } }, { enabled: { equals: true } }] }, depth: 0, pagination: false, overrideAccess: true, req: ctx.req });
  const reach: number[] = [];
  const unreached: string[] = [];
  for (const user of docs) {
    const req = await createLocalReq({ user: { ...user, collection: "users" } as never }, ctx.req.payload);
    req.transactionID = ctx.req.transactionID;
    const scope = await storyScope(req);
    if (scopeManages(scope, id) || scopeParticipates(scope, id)) reach.push(user.id);
    else unreached.push(user.name);
  }
  if (reach.length) await notify(ctx.req, { kind: "mentions", recipients: reach, story: id, data: { tab: "comments", note: noteId } });
  return unreached;
}

export async function storyNotes(ctx: ScreenContext, id: number, resolved: boolean, page: number, filter: NoteFilter = {}) {
  const manager = await authorize(ctx, id);
  const { payload } = ctx.req;
  const [summary, notes] = await Promise.all([
    storyNoteSummary(ctx, id),
    payload.find({ collection: "story-notes", where: { and: [{ story: { equals: id } }, { resolved: resolved ? { equals: true } : { not_equals: true } }, ...(filter.onDraft ? [{ onDraft: { equals: true } }] : [])] }, limit: filter.onDraft ? 200 : 15, page, sort: "-updatedAt", ...read(ctx) })
  ]);
  const ids = [...new Set(notes.docs.flatMap((note) => [note.author, ...(note.replies ?? []).map((reply) => reply.author)]).map(relationId).filter((actor) => actor !== null))];
  const users = ids.length ? (await payload.find({ collection: "users", where: { id: { in: ids } }, select: { name: true, linkedPerson: true }, pagination: false, ...read(ctx) })).docs : [];
  const names = new Map(users.map((user) => [user.id, user.name]));
  const avatars = await userAvatarUrls(ctx, users);
  const author = (id: unknown) => {
    const actor = Number(relationId(id)) || 0;
    return { id: actor, name: names.get(actor) ?? "Former newsroom member", avatarUrl: avatars.get(actor) ?? null };
  };
  return {
    summary, hasNextPage: notes.hasNextPage,
    threads: notes.docs.map((note) => ({
      id: note.id, text: note.text, author: author(note.author), via: storedAttribution(note.origin, note.application).application, createdAt: note.createdAt, updatedAt: note.updatedAt, resolved: note.resolved === true,
      anchor: (note.anchor ?? null) as NoteAnchor | null, suggestion: note.suggestion ?? null, alternative: note.alternative ?? null,
      canResolve: manager || sameId(note.author, ctx.user.id),
      replies: (note.replies ?? []).map((reply) => ({ id: reply.id, text: reply.text, at: reply.at, author: author(reply.author), via: storedAttribution(reply.origin, reply.application).application }))
    }))
  };
}

export async function storyNotePreviews(ctx: ScreenContext, id: number): Promise<ArticleNotesResponse> {
  const { summary, threads } = await storyNotes(ctx, id, false, 1);
  return { summary, open: threads.slice(0, 3).map(({ id, author, createdAt, updatedAt, text, replies }) => ({ id, author, createdAt, updatedAt, excerpt: text.slice(0, 220), replyCount: replies.length })) };
}

export async function changeStoryNote(ctx: ScreenContext, id: number, noteId: number | null, input: { text?: unknown; resolved?: unknown; expected?: unknown; anchor?: unknown; suggestion?: unknown; alternative?: unknown; mentions?: unknown }) {
  const manager = await authorize(ctx, id);
  const { req } = ctx;
  const { payload } = req;
  const actor = Number(ctx.user.id);
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if ((noteId === null || input.resolved === undefined) && (!text || text.length > 4000)) throw new APIError("Enter a note of 1 to 4,000 characters.", 400);
  const opts = { req, overrideAccess: true as const, depth: 0 };
  if (noteId === null) {
    return inTransaction(req, async () => {
      const anchor = readAnchor(input.anchor);
      const [suggestion, alternative] = [positive(input.suggestion), positive(input.alternative)];
      // What is said about the draft stays with those who may read the draft (collab/access.ts).
      const onDraft = Boolean(anchor || suggestion || alternative);
      if (onDraft && !(await collabRoleFor(req, id))) throw new APIError("You can't comment on this draft.", 403);
      const note = await payload.create({ collection: "story-notes", data: { story: id, author: actor, text, resolved: false, onDraft, anchor, suggestion, alternative, ...attributionData(req) } as never, ...opts });
      await recordActivity(req, { action: "comment-added", story: id, record: note.id });
      if (onDraft) await notifyNews(await collabDb(payload, req), id, "comments");
      return { saved: true, id: note.id, notReached: await tellMentioned(ctx, id, note.id, input.mentions) };
    });
  }
  const started = await initTransaction(req);
  try {
    await (await drizzleFor(payload, req)).execute(sql`select id from story_notes where id = ${noteId} and story_id = ${id} for update`);
    const note = await payload.findByID({ collection: "story-notes", id: noteId, ...read(ctx) });
    if (!sameId(note.story, id)) throw new APIError("Note not found.", 404);
    if (typeof input.resolved === "boolean") {
      if (!manager && !sameId(note.author, actor)) throw new APIError("Only the author or a story manager can resolve this note.", 403);
      if (input.expected !== note.updatedAt) throw new APIError("This note changed. Reload it before saving.", 409);
      await payload.update({ collection: "story-notes", id: noteId, data: { resolved: input.resolved }, ...opts });
    } else {
      if (note.resolved) throw new APIError("Reopen this note before replying.", 409);
      await payload.update({ collection: "story-notes", id: noteId, data: { replies: [...(note.replies ?? []), { author: actor, text, at: ctx.now.toISOString(), ...attributionData(req) }] } as never, ...opts });
      await recordActivity(req, { action: "comment-added", story: id, record: noteId });
    }
    const notReached = input.resolved === undefined ? await tellMentioned(ctx, id, noteId, input.mentions) : [];
    await notifyNews(await collabDb(payload, req), id, "comments");
    if (started) await commitTransaction(req);
    return { saved: true, id: noteId, notReached };
  } catch (error) {
    if (started) await killTransaction(req);
    throw error;
  }
}
export type StoryNotes = Awaited<ReturnType<typeof storyNotes>>;
