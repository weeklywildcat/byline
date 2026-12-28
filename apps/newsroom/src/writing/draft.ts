import { stableDigest } from "@byline/content";
import { applyPassages, bindEditor, exportBody, privilegedFingerprint, sharedPassages, type TargetPassage } from "@byline/editor/collab";
import { alignPassages, bodyPassages, stable, toBody, type Passage, type PlacedPassage, type SerializedBody, type SerializedNode } from "@byline/editor/passages";
import { hasPrivilegedBlocks } from "@byline/editor/permissions";
import { APIError, type PayloadRequest } from "payload";
import { applyUpdate, Doc, encodeStateAsUpdate, mergeUpdates } from "yjs";
import { atLeast, requestUser } from "../access/user";
import { actorFor, attributionFor } from "../activity/attribution";
import { activeDocument, appendUpdate, collabDb, documentUpdates, notifyCollab, readDocument } from "../collab/db";
import { buildDoc, checkpointStory, contentFields, latestVersionId, storyEditor } from "../collab/document";
import { COLLAB_FIELDS, readFields, readPath, writeField } from "../collab/fields";
import { inTransaction, lockRow } from "../db/locks";
import type { Story } from "../payload-types";

/**
 * Reading and changing a Story's accepted draft from the server
 * (docs/collaborative-writing.md#changing-the-draft-from-the-server): the one
 * way accepted suggestions, restored passages, merges and apps' edits reach
 * the article. While a Story is written together the change goes into the
 * shared document, as the smallest edit that makes it, and everyone sees it;
 * otherwise it is an ordinary Payload draft save. Either way it runs under
 * the Story's row lock and leaves a version behind.
 */

export type DraftState = {
  /** Written together right now. */
  shared: boolean;
  generation: string | null;
  body: SerializedBody;
  passages: PlacedPassage[];
  fields: Record<string, unknown>;
  /** Changes whenever the words, formatting or fields do. */
  revision: string;
};

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export const draftDigest = (passages: readonly PlacedPassage[], fields: Record<string, unknown>) => stableDigest({ body: passages.map((entry) => entry.passage.key), fields: contentFields(fields) });

/** Outside a shared draft a passage is known by where it is and exactly what it says. */
export const storedPassageId = (index: number, passage: Passage) => `v:${index}:${stableDigest(passage.key).slice(0, 12)}`;

function state(body: SerializedBody, ids: readonly string[] | null, fields: Record<string, unknown>, generation: string | null): DraftState {
  const passages = bodyPassages(body);
  if (ids && ids.length !== passages.length) throw new Error("The shared draft's passages could not be read.");
  const placed = passages.map((passage, index) => ({ id: ids?.[index] ?? storedPassageId(index, passage), passage }));
  return { shared: generation !== null, generation, body, passages: placed, fields, revision: draftDigest(placed, fields) };
}

async function openMirror(req: PayloadRequest, source: Doc) {
  const editor = storyEditor(req.payload);
  const doc = new Doc();
  const session = bindEditor(editor, doc);
  applyUpdate(doc, encodeStateAsUpdate(source), "load");
  source.destroy();
  await settle();
  return { editor, doc, close: () => { session.dispose(); doc.destroy(); } };
}

/** The accepted draft as it is now, including what is stored but not yet in a version. */
export async function readDraft(req: PayloadRequest, storyId: number, key = "main"): Promise<DraftState> {
  const db = await collabDb(req.payload, req);
  const row = await activeDocument(db, storyId, key);
  const stored = row ? await readDocument(db, row.id) : null;
  if (stored) {
    const mirror = await openMirror(req, buildDoc(stored.row, stored.updates).doc);
    try {
      return state(exportBody(mirror.editor) as SerializedBody, sharedPassages(mirror.doc).map((entry) => entry.id), readFields(mirror.doc), stored.row.generation);
    } finally {
      mirror.close();
    }
  }
  if (key !== "main") throw new APIError("This draft isn't open.", 409);
  const story = await req.payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true, req });
  return state((story.body ?? { root: { children: [] } }) as unknown as SerializedBody, null, contentFields(story as unknown as Record<string, unknown>), null);
}

export type DraftChange = { passages?: TargetPassage[]; fields?: Record<string, unknown> };
export type DraftChangeResult = {
  changed: boolean;
  version: number | null;
  before: DraftState;
  after: DraftState;
  /** Passages that had to be replaced to change shape, old id to new. */
  moved: Record<string, string>;
};

/** Which current passage each passage of a wanted body continues, by what they say. */
export function targetsFor(current: readonly PlacedPassage[], nodes: readonly SerializedNode[]): TargetPassage[] {
  const pairs = new Map(alignPassages(current.map((entry) => entry.passage), bodyPassages(toBody(null, nodes))).map(([from, to]) => [to, from]));
  return nodes.map((node, index) => ({ from: pairs.get(index) ?? null, node }));
}

/**
 * Change the draft. `work` sees it as it is under the lock and returns what it
 * should be; returning null changes nothing. `authors` are the people whose
 * words these are, when that isn't the person doing it.
 */
export async function changeDraft(req: PayloadRequest, storyId: number, work: (draft: DraftState) => Promise<DraftChange | null> | DraftChange | null, options: { authors?: number[]; key?: string } = {}): Promise<DraftChangeResult> {
  return inTransaction(req, async () => {
    await lockRow(req, "stories", storyId);
    const key = options.key ?? "main";
    const db = await collabDb(req.payload, req);
    const row = await activeDocument(db, storyId, key, { lock: true });
    if (!row) return changeStoredDraft(req, storyId, key, work);

    const { doc: source } = buildDoc(row, await documentUpdates(db, row));
    const mirror = await openMirror(req, source);
    try {
      const read = () => state(exportBody(mirror.editor) as SerializedBody, sharedPassages(mirror.doc).map((entry) => entry.id), readFields(mirror.doc), row.generation);
      const before = read();
      const change = await work(before);
      if (!change) return { changed: false, version: row.materializedVersion, before, after: before, moved: {} };
      const editorOnly = privilegedFingerprint(mirror.doc);
      const updates: Uint8Array[] = [];
      const collect = (update: Uint8Array) => { updates.push(update); };
      mirror.doc.on("update", collect);
      if (change.passages) applyPassages(mirror.editor, change.passages.length ? change.passages : [{ from: null, node: toBody(null, []).root.children![0]! }]);
      for (const field of COLLAB_FIELDS) {
        const value = change.fields ? readPath(change.fields, field) : undefined;
        if (value !== undefined) writeField(mirror.doc, field, value);
      }
      mirror.doc.off("update", collect);
      if (!atLeast(requestUser(req), "editor") && privilegedFingerprint(mirror.doc) !== editorOnly) throw new APIError("Only editors can change an editor's note or interactive.", 403);
      const after = read();
      if (!updates.length || after.revision === before.revision) return { changed: false, version: row.materializedVersion, before, after: before, moved: {} };
      const { origin, application } = attributionFor(req);
      const seq = await appendUpdate(db, row.id, mergeUpdates(updates), { actor: actorFor(req), origin, application, authors: options.authors });
      await notifyCollab(db, { type: "appended", documentId: row.id, seq });
      const saved = await checkpointStory(req, storyId, { key });
      const moved: Record<string, string> = {};
      change.passages?.forEach((entry, index) => {
        const was = entry.from === null ? undefined : before.passages[entry.from]?.id;
        const now = after.passages[index]?.id;
        if (was && now && was !== now) moved[was] = now;
      });
      return { changed: true, version: saved?.version ?? null, before, after, moved };
    } finally {
      mirror.close();
    }
  });
}

async function changeStoredDraft(req: PayloadRequest, storyId: number, key: string, work: (draft: DraftState) => Promise<DraftChange | null> | DraftChange | null): Promise<DraftChangeResult> {
  if (key !== "main") throw new APIError("This draft isn't open.", 409);
  const before = await readDraft(req, storyId);
  const change = await work(before);
  const same = !change || ((!change.passages || stable(change.passages.map((entry) => entry.node)) === stable(before.passages.map((entry) => entry.passage.node))) && !change.fields);
  if (same) return { changed: false, version: await latestVersionId(req, storyId), before, after: before, moved: {} };
  const body = change!.passages ? toBody(before.body, change!.passages.map((entry) => entry.node)) : before.body;
  if (!atLeast(requestUser(req), "editor")) {
    const editorOnly = (value: SerializedBody) => stable(bodyPassages(value).filter((entry) => hasPrivilegedBlocks({ root: { children: [entry.node] } })).map((entry) => entry.key));
    if (editorOnly(body) !== editorOnly(before.body)) throw new APIError("Only editors can change an editor's note or interactive.", 403);
  }
  const saved = await req.payload.update({ collection: "stories", id: storyId, draft: true, depth: 0, req, overrideAccess: false, overrideLock: false, data: { ...change!.fields, ...(change!.passages ? { body } : {}) } as never }) as Story;
  const after = state(saved.body as unknown as SerializedBody, null, contentFields(saved as unknown as Record<string, unknown>), null);
  return { changed: true, version: await latestVersionId(req, storyId), before, after, moved: {} };
}
