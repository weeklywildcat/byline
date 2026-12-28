import { randomUUID } from "node:crypto";
import { bindEditor, COLLAB_SCHEMA_VERSION, exportBody, seedEditor } from "@byline/editor/collab";
import { createHeadlessEditor } from "@payloadcms/richtext-lexical/lexical/headless";
import { getEnabledNodes, type SanitizedServerEditorConfig } from "@payloadcms/richtext-lexical";
import { APIError, createLocalReq, type Payload, type PayloadRequest } from "payload";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { inTransaction, lockRow } from "../db/locks";
import type { Story } from "../payload-types";
import { and, desc, eq, gt, isNotNull, lte } from "drizzle-orm";
import { activeDocument, collabDb, collabUpdates, contributorsBetween, documentUpdates, insertDocument, markMaterialized, notifyCollab, type CollabDocumentRow, type StoredUpdate } from "./db";
import { COLLAB_WRITE, type CollabWriteContext } from "./context";
import { readFields, readPath, seedFields, writePath, COLLAB_FIELDS, storedValue } from "./fields";
import { alternativeContent, saveAlternativeContent } from "../writing/alternative-content";

/**
 * Server-side life of a Story's shared document
 * (docs/adr/0001-collaborative-editing.md): seeding it once from the Payload
 * draft, rebuilding it from PostgreSQL, and materializing it back into a
 * Payload draft version under the Story's row lock (the revision fence).
 */

type Editor = ReturnType<typeof createHeadlessEditor>;

function bodyEditorConfig(payload: Payload): SanitizedServerEditorConfig {
  const field = payload.collections.stories.config.flattenedFields.find((entry) => "name" in entry && entry.name === "body") as { editor?: { editorConfig?: SanitizedServerEditorConfig } } | undefined;
  const config = field?.editor?.editorConfig;
  if (!config) throw new Error("The Story body editor is not configured.");
  return config;
}

/** A headless Lexical editor with exactly the Story body's nodes. */
export function storyEditor(payload: Payload): Editor {
  return createHeadlessEditor({ nodes: getEnabledNodes({ editorConfig: bodyEditorConfig(payload) }), onError: (error) => { throw error; } });
}

export type SharedState = { body: { root: Record<string, unknown> }; fields: Record<string, unknown> };

/** Lexical commits remote changes on a microtask; materialization waits for it. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** The body and fields a document holds, as a Payload Story patch. */
export async function materializeDoc(payload: Payload, doc: Doc): Promise<SharedState> {
  const editor = storyEditor(payload);
  const mirror = new Doc();
  const session = bindEditor(editor, mirror);
  try {
    applyUpdate(mirror, encodeStateAsUpdate(doc), "materialize");
    await settle();
    return { body: exportBody(editor) as SharedState["body"], fields: readFields(doc) };
  } finally {
    session.dispose();
    mirror.destroy();
  }
}

/** Rebuild a document from its snapshot and the updates after it (read together: `readDocument`, or under the row's lock). */
export function buildDoc(row: CollabDocumentRow, updates: readonly StoredUpdate[]): { doc: Doc; seq: number } {
  const doc = new Doc();
  if (row.snapshot) applyUpdate(doc, row.snapshot, "load");
  let seq = row.snapshotSeq;
  for (const entry of updates) {
    applyUpdate(doc, entry.update, "load");
    seq = entry.seq;
  }
  return { doc, seq };
}

/** Whether a Story can collaborate at all: Byline-editor body, not archived HTML, not in the trash. */
export function canCollaborate(story: Pick<Story, "contentFormat"> & { deletedAt?: string | null }): boolean {
  return story.contentFormat !== "legacy-html" && !story.deletedAt;
}

/** The shared fields of a Story-shaped record, in stored form (relations as ids). */
export function contentFields(story: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  for (const field of COLLAB_FIELDS) {
    // Payload keeps an empty text field as null, a shared document as "": both say nothing.
    const value = storedValue(field, readPath(story, field));
    writePath(fields, field, value === "" ? null : value);
  }
  return fields;
}

export async function latestVersionId(req: PayloadRequest, storyId: number): Promise<number | null> {
  const { docs } = await req.payload.findVersions({ collection: "stories", where: { parent: { equals: storyId } }, sort: ["-updatedAt", "-id"], limit: 1, depth: 0, select: { autosave: true }, overrideAccess: true, req });
  return docs[0] ? Number(docs[0].id) : null;
}

/**
 * The Story's active document, seeding it from the latest Payload draft if it
 * has none. Runs under the Story's row lock, so two people opening a story at
 * once get one document, seeded once.
 */
export async function openStoryDocument(req: PayloadRequest, storyId: number, key = "main"): Promise<CollabDocumentRow> {
  return inTransaction(req, async () => {
    await lockRow(req, "stories", storyId);
    const db = await collabDb(req.payload, req);
    const existing = await activeDocument(db, storyId, key);
    if (existing) return existing;
    const story = await req.payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true, req }) as Story & { deletedAt?: string | null };
    if (!canCollaborate(story)) throw new APIError("This story can't be written together.", 409);
    const content = key === "main" ? { body: story.body, fields: story as unknown as Record<string, unknown> } : await alternativeContent(req, storyId, key);
    const doc = new Doc();
    const editor = storyEditor(req.payload);
    const session = bindEditor(editor, doc);
    try {
      seedEditor(session, editor, content.body as never);
      seedFields(doc, content.fields);
      const row = await insertDocument(db, {
        storyId, key, generation: randomUUID(), schemaVersion: COLLAB_SCHEMA_VERSION,
        baseVersion: await latestVersionId(req, storyId), createdBy: Number(req.user?.id) || null,
        snapshot: encodeStateAsUpdate(doc)
      });
      if (!row) throw new APIError("Another session is starting this story. Try again.", 409);
      return row;
    } finally {
      session.dispose();
      doc.destroy();
    }
  });
}

export type CheckpointResult = { documentId: number; seq: number; version: number | null; changed: boolean };

export { COLLAB_WRITE, type CollabWriteContext } from "./context";

/**
 * The revision fence: under the Story's row lock, materialize every update
 * acknowledged so far into a Payload draft version and return it. Anything
 * that must act on an exact revision (submit, publish, schedule, restore,
 * server edits) calls this first and then uses the returned version.
 *
 * Attribution: the version's actor is the person who wrote last; every
 * account that changed content since the last checkpoint is recorded as a
 * contributor. Nobody who only opened the story is.
 */
export async function checkpointStory(req: PayloadRequest, storyId: number, options: { key?: string; label?: string } = {}): Promise<CheckpointResult | null> {
  return inTransaction(req, async () => {
    await lockRow(req, "stories", storyId);
    const db = await collabDb(req.payload, req);
    const row = await activeDocument(db, storyId, options.key ?? "main", { lock: true });
    if (!row) return null;
    if (row.lastSeq <= row.materializedSeq) return { documentId: row.id, seq: row.materializedSeq, version: row.materializedVersion, changed: false };
    const { doc, seq } = buildDoc(row, await documentUpdates(db, row, row.lastSeq));
    try {
      // The Story's own editor must be able to read the document: a node type it doesn't know throws here, and nothing is saved.
      let state: SharedState;
      try {
        state = await materializeDoc(req.payload, doc);
      } catch (error) {
        req.payload.logger.error({ err: error, msg: `Collaborative document ${row.id} for story ${storyId} could not be materialized` });
        throw new APIError("The shared draft has content Byline can't save. Ask an administrator to check it.", 422);
      }
      if (row.key !== "main") {
        // An alternative draft is never a version of the Story: it is saved beside it.
        await saveAlternativeContent(req, storyId, row.key, state as never);
        await markMaterialized(db, row.id, seq, null);
        await notifyCollab(db, { type: "materialized", documentId: row.id, seq, version: null });
        return { documentId: row.id, seq, version: null, changed: true };
      }
      const contributors = await contributorsBetween(db, row.id, row.materializedSeq, seq);
      const lastActor = contributors.length ? await lastActorBetween(req, row.id, row.materializedSeq, seq) : null;
      // A request of its own (same transaction), so the write's hooks never see or change the caller's context.
      const user = lastActor && !sameUser(req.user, lastActor) ? await staffUser(req, lastActor) : req.user;
      const actorReq = await createLocalReq({ user: user ?? undefined, context: { [COLLAB_WRITE]: { documentId: row.id, seq, contributors } satisfies CollabWriteContext } }, req.payload);
      actorReq.transactionID = req.transactionID;
      await req.payload.update({
        collection: "stories", id: storyId, draft: true, autosave: true, depth: 0, overrideAccess: true, req: actorReq,
        data: { ...state.fields, body: state.body } as never
      });
      const version = await latestVersionId(req, storyId);
      await markMaterialized(db, row.id, seq, version);
      await notifyCollab(db, { type: "materialized", documentId: row.id, seq, version });
      return { documentId: row.id, seq, version, changed: true };
    } finally {
      doc.destroy();
    }
  });
}

function sameUser(user: unknown, id: number) {
  return Number((user as { id?: unknown } | null)?.id) === id;
}

async function staffUser(req: PayloadRequest, id: number) {
  // A deleted account's writing is still saved; the version just has nobody to name.
  const user = await req.payload.findByID({ collection: "users", id, depth: 0, overrideAccess: true, disableErrors: true, req });
  return user ? { ...user, collection: "users" } as never : null;
}

async function lastActorBetween(req: PayloadRequest, documentId: number, after: number, upTo: number): Promise<number | null> {
  const db = await collabDb(req.payload, req);
  const [row] = await db.select({ actor: collabUpdates.actor }).from(collabUpdates)
    .where(and(eq(collabUpdates.documentId, documentId), gt(collabUpdates.seq, after), lte(collabUpdates.seq, upTo), isNotNull(collabUpdates.actor)))
    .orderBy(desc(collabUpdates.seq)).limit(1);
  return row?.actor ?? null;
}
