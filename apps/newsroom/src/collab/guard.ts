import { isDeepStrictEqual } from "node:util";
import { APIError, type Access, type Payload, type Where, type CollectionAfterChangeHook, type CollectionBeforeChangeHook, type CollectionBeforeOperationHook, type PayloadRequest } from "payload";
import { attributionFor } from "../activity/attribution";
import { activeDocument, collabDb, collaborativeStoryIds, retireDocument } from "./db";
import { checkpointStory, COLLAB_WRITE } from "./document";
import { COLLAB_FIELDS, readPath, storedValue, writePath } from "./fields";

/**
 * One writer for a collaborative Story's content
 * (docs/adr/0001-collaborative-editing.md#one-writer).
 *
 * While a Story has an active shared document, its body and shared fields
 * change only through that document: the collaboration server materializes
 * it (COLLAB_WRITE). Every other Story write (publish, a status change, the
 * admin, REST, an integration) is fenced first, so it acts on exactly what
 * has been saved, and its content comes from the shared document:
 *
 * - a person's write keeps the shared content (the browser sends its form,
 *   which already shows the shared draft);
 * - an integration that tries to change content is refused with a conflict,
 *   so it never thinks an edit landed when it didn't;
 * - restoring a version replaces the shared document: it is retired, and
 *   everyone reloads the restored draft.
 */

const ACTIVE = (id: number | string) => `bylineCollabActive:${id}`;
const RESTORE = "bylineCollabRestore";
const CONTENT_PATHS: readonly string[] = ["body", ...COLLAB_FIELDS];

async function activeFor(req: PayloadRequest, storyId: number) {
  const key = ACTIVE(storyId);
  if (key in req.context) return req.context[key] as number | null;
  const row = await activeDocument(await collabDb(req.payload, req), storyId, "main");
  req.context[key] = row?.id ?? null;
  return row?.id ?? null;
}

function storyIdOf(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Shared Stories a bulk update reaches. More than this in one request is refused rather than half-fenced. */
const BULK_LIMIT = 100;

/**
 * Fence before any Story update or restore: materialize the shared document,
 * so an update starts from it and a restore never loses what it replaces. A
 * bulk update (`where`) never runs this hook again per Story, so every shared
 * Story it reaches is fenced here.
 */
export const fenceCollaborativeStory: CollectionBeforeOperationHook = async ({ args, operation, req }) => {
  if (req.context[COLLAB_WRITE] || req.context.bylineImport === true) return args;
  if (operation === "restoreVersion") {
    req.context[RESTORE] = true;
    const version = await req.payload.findVersionByID({ collection: "stories", id: String((args as { id: unknown }).id), depth: 0, overrideAccess: true, disableErrors: true, req, select: { parent: true } as never }) as { parent?: unknown } | null;
    const restored = storyIdOf(version?.parent);
    if (restored !== null && await activeFor(req, restored)) await checkpointStory(req, restored);
    return args;
  }
  if (operation !== "update") return args;
  const target = args as { id?: unknown; where?: Where };
  if (target.id === undefined && target.where) {
    const shared = await collaborativeStoryIds(await collabDb(req.payload, req));
    if (!shared.length) return args;
    const { docs } = await req.payload.find({ collection: "stories", where: { and: [target.where, { id: { in: shared } }] }, draft: true, depth: 0, limit: BULK_LIMIT + 1, pagination: false, overrideAccess: true, req, select: { headline: true } });
    if (docs.length > BULK_LIMIT) throw new APIError("Too many of these stories are being written together. Change fewer at a time.", 409);
    for (const story of docs) await checkpointStory(req, Number(story.id));
    return docs.length ? { ...args, overrideLock: true } : args;
  }
  const storyId = storyIdOf(target.id);
  if (storyId === null) return args;
  if (!(await activeFor(req, storyId))) return args;
  await checkpointStory(req, storyId);
  // Payload's one-editor lock doesn't apply: everyone writes the same shared draft.
  return { ...args, overrideLock: true };
};

export const guardCollaborativeContent: CollectionBeforeChangeHook = async ({ data, originalDoc, operation, req }) => {
  if (operation !== "update" || req.context[COLLAB_WRITE] || req.context.bylineImport === true) return data;
  const storyId = storyIdOf(originalDoc?.id);
  if (storyId === null || !(await activeFor(req, storyId))) return data;
  if (req.context[RESTORE]) return data;
  const integration = attributionFor(req).origin === "integration";
  for (const path of CONTENT_PATHS) {
    const incoming = readPath(data, path);
    if (incoming === undefined) continue;
    const current = readPath(originalDoc, path);
    const same = path === "body" ? isDeepStrictEqual(incoming, current) : isDeepStrictEqual(storedValue(path as never, incoming), storedValue(path as never, current));
    if (same) continue;
    if (integration) {
      throw new APIError("This story is being written together. Change its text in the shared draft, then try again.", 409, { code: "collaborative_story", field: path }, true);
    }
    writePath(data, path, current);
  }
  return data;
};

/** A restored version replaces the shared document; clients reload it (the notice commits with the restore). */
export const retireAfterRestore: CollectionAfterChangeHook = async ({ doc, req }) => {
  if (!req.context[RESTORE]) return doc;
  delete req.context[RESTORE];
  const storyId = storyIdOf(doc?.id);
  const documentId = storyId === null ? null : await activeFor(req, storyId);
  if (documentId) {
    const db = await collabDb(req.payload, req);
    const row = await activeDocument(db, storyId!, "main", { lock: true });
    // Someone's acknowledged writing arrived after the fence: replacing it now would lose it.
    if (row && row.lastSeq > row.materializedSeq) throw new APIError("Someone wrote in this story while it was being restored. Try again.", 409);
    await retireDocument(db, documentId, "restored");
    req.context[ACTIVE(storyId!)] = null;
  }
  return doc;
};

/**
 * Payload's editing lock ("someone else is editing") never shows for a
 * collaborative Story: the lock collection's read access hides those rows, so
 * the document view and form state treat the Story as unlocked. Payload adds
 * that collection while sanitizing the config, so this runs on init.
 */
export function hideCollaborativeLocks(payload: Payload): void {
  const collection = payload.collections["payload-locked-documents" as never] as { config: { access: { read?: Access } } } | undefined;
  if (!collection) return;
  const previous = collection.config.access.read;
  collection.config.access.read = async (args) => {
    const allowed = previous ? await previous(args) : Boolean(args.req.user);
    if (!allowed) return allowed;
    const stories = await collaborativeStoryIds(await collabDb(args.req.payload, args.req));
    if (!stories.length) return allowed;
    const hide: Where = { or: [{ "document.relationTo": { not_equals: "stories" } }, { "document.value": { not_in: stories } }] };
    return allowed === true ? hide : { and: [allowed, hide] };
  };
}
