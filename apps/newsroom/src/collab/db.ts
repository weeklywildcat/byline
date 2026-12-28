import type { PostgresAdapter, PostgresAdapterArgs } from "@payloadcms/db-postgres";
import { and, asc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { bigint, customType, index, integer, jsonb, pgTable, primaryKey, serial, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import type { Payload, PayloadRequest } from "payload";

/**
 * Durable state of collaborative documents
 * (docs/adr/0001-collaborative-editing.md#documents-persistence-and-saved-state).
 * Like presence and polls, these are PostgreSQL tables outside Payload
 * collections: never in the admin, the REST/GraphQL APIs or a public
 * projection. Updates are append-only until compaction folds them into the
 * document's snapshot.
 */

const bytea = customType<{ data: Uint8Array; driverData: Buffer }>({
  dataType: () => "bytea",
  toDriver: (value) => Buffer.from(value.buffer, value.byteOffset, value.byteLength),
  fromDriver: (value) => new Uint8Array(value)
});

export type CollabDocumentState = "active" | "retired";

export const collabDocuments = pgTable("byline_collab_documents", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").notNull(),
  /** `main` for the working draft; `alt:<id>` for an alternative draft. */
  key: varchar("doc_key", { length: 64 }).notNull(),
  /** Changes whenever the document is replaced (a restore, a re-seed); clients holding an old one must reload. */
  generation: varchar("generation", { length: 36 }).notNull(),
  state: varchar("state", { length: 12 }).$type<CollabDocumentState>().notNull(),
  schemaVersion: integer("schema_version").notNull(),
  /** The Payload version the document was seeded from. */
  baseVersion: integer("base_version"),
  createdBy: integer("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  snapshot: bytea("snapshot"),
  snapshotSeq: bigint("snapshot_seq", { mode: "number" }).notNull().default(0),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  /** The update sequence and Payload version last materialized (a checkpoint). */
  materializedSeq: bigint("materialized_seq", { mode: "number" }).notNull().default(0),
  materializedVersion: integer("materialized_version"),
  materializedAt: timestamp("materialized_at", { withTimezone: true, mode: "date" }),
  retiredAt: timestamp("retired_at", { withTimezone: true, mode: "date" }),
  retiredReason: varchar("retired_reason", { length: 32 })
}, (table) => [
  // The claim: at most one active document per story and key. Initialization is the insert.
  uniqueIndex("byline_collab_documents_active").on(table.storyId, table.key).where(sql`state = 'active'`),
  index("byline_collab_documents_story").on(table.storyId)
]);

export const collabUpdates = pgTable("byline_collab_updates", {
  documentId: integer("document_id").notNull().references(() => collabDocuments.id, { onDelete: "cascade" }),
  seq: bigint("seq", { mode: "number" }).notNull(),
  update: bytea("update").notNull(),
  /** The authenticated account whose connection sent it; never taken from the client. */
  actor: integer("actor"),
  origin: varchar("origin", { length: 12 }).$type<"direct" | "integration" | "system">().notNull(),
  application: jsonb("application"),
  /** Whose words it carries besides the actor's: accepting a suggestion is the editor's act and its author's writing. */
  authors: jsonb("authors").$type<number[]>(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow()
}, (table) => [
  primaryKey({ columns: [table.documentId, table.seq] }),
  index("byline_collab_updates_actor").on(table.documentId, table.actor)
]);

type SchemaHook = NonNullable<PostgresAdapterArgs["beforeSchemaInit"]>[number];
export const addCollabTables: SchemaHook = ({ schema }) => ({
  ...schema, tables: { ...schema.tables, byline_collab_documents: collabDocuments, byline_collab_updates: collabUpdates }
});

export type CollabDocumentRow = typeof collabDocuments.$inferSelect;
export type Drizzle = PostgresAdapter["drizzle"];

/** The pool, or the request's open transaction when there is one (so a fence's reads and writes commit together). */
export async function collabDb(payload: Payload, req?: PayloadRequest): Promise<Drizzle> {
  const adapter = payload.db as unknown as PostgresAdapter;
  const transactionID = req ? await req.transactionID : undefined;
  if (transactionID) {
    const session = adapter.sessions[String(transactionID)];
    if (session) return session.db as unknown as Drizzle;
  }
  return adapter.drizzle;
}

/**
 * A Story's active document. `lock` (inside a transaction) holds off writers
 * and compaction until it ends: a checkpoint reads the snapshot and its
 * updates as one state, and nothing is acknowledged between that and retiring.
 */
export async function activeDocument(db: Drizzle, storyId: number, key = "main", options: { lock?: boolean } = {}): Promise<CollabDocumentRow | null> {
  const query = db.select().from(collabDocuments).where(and(eq(collabDocuments.storyId, storyId), eq(collabDocuments.key, key), eq(collabDocuments.state, "active"))).limit(1);
  const [row] = await (options.lock ? query.for("update") : query);
  return row ?? null;
}

/** A document's row and updates as one consistent state, whatever compaction is doing. */
export async function readDocument(db: Drizzle, id: number): Promise<{ row: CollabDocumentRow; updates: StoredUpdate[] } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(collabDocuments).where(eq(collabDocuments.id, id)).for("share");
    return row ? { row, updates: await documentUpdates(tx as unknown as Drizzle, row) } : null;
  });
}

/** Updates stored after `seq` (written by another process or a server edit). */
export async function updatesAfter(db: Drizzle, documentId: number, seq: number): Promise<StoredUpdate[]> {
  return db.select({ seq: collabUpdates.seq, update: collabUpdates.update, actor: collabUpdates.actor }).from(collabUpdates)
    .where(and(eq(collabUpdates.documentId, documentId), gt(collabUpdates.seq, seq))).orderBy(asc(collabUpdates.seq));
}

/** A permanently deleted Story takes its shared drafts with it (open ones close). */
export async function deleteStoryDocuments(db: Drizzle, storyId: number): Promise<void> {
  const rows = await db.delete(collabDocuments).where(eq(collabDocuments.storyId, storyId)).returning({ id: collabDocuments.id });
  for (const row of rows) await notifyCollab(db, { type: "retired", documentId: row.id });
}

export async function documentById(db: Drizzle, id: number): Promise<CollabDocumentRow | null> {
  const [row] = await db.select().from(collabDocuments).where(eq(collabDocuments.id, id)).limit(1);
  return row ?? null;
}

/** Stories with an active main document, among `ids` (all of them when omitted). */
export async function collaborativeStoryIds(db: Drizzle, ids?: readonly number[]): Promise<number[]> {
  if (ids && !ids.length) return [];
  const where = ids ? and(eq(collabDocuments.state, "active"), eq(collabDocuments.key, "main"), inArray(collabDocuments.storyId, [...ids])) : and(eq(collabDocuments.state, "active"), eq(collabDocuments.key, "main"));
  const rows = await db.select({ storyId: collabDocuments.storyId }).from(collabDocuments).where(where);
  return rows.map((row) => row.storyId);
}

export type NewDocument = Pick<CollabDocumentRow, "storyId" | "key" | "generation" | "schemaVersion" | "baseVersion" | "createdBy" | "snapshot">;

/** Claim the active slot. Returns null when another process already holds it. */
export async function insertDocument(db: Drizzle, values: NewDocument): Promise<CollabDocumentRow | null> {
  const [row] = await db.insert(collabDocuments).values({ ...values, state: "active" }).onConflictDoNothing().returning();
  return row ?? null;
}

export type UpdateAttribution = { actor: number | null; origin: "direct" | "integration" | "system"; application?: Record<string, unknown> | null; authors?: number[] };

/** Append one update and return its sequence number. Durable once this resolves. */
export async function appendUpdate(db: Drizzle, documentId: number, update: Uint8Array, attribution: UpdateAttribution): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx.update(collabDocuments)
      .set({ lastSeq: sql`${collabDocuments.lastSeq} + 1`, updatedAt: new Date() })
      .where(and(eq(collabDocuments.id, documentId), eq(collabDocuments.state, "active")))
      .returning({ seq: collabDocuments.lastSeq });
    if (!row) throw new CollabDocumentRetired(documentId);
    await tx.insert(collabUpdates).values({ documentId, seq: row.seq, update, actor: attribution.actor, origin: attribution.origin, application: attribution.application ?? null, authors: attribution.authors?.length ? attribution.authors : null });
    return row.seq;
  });
}

export class CollabDocumentRetired extends Error {
  constructor(readonly documentId: number) {
    super("This collaborative document was replaced.");
  }
}

export type StoredUpdate = { seq: number; update: Uint8Array; actor: number | null };

/** Every update after the snapshot, in order. */
export async function documentUpdates(db: Drizzle, row: CollabDocumentRow, upTo?: number): Promise<StoredUpdate[]> {
  const where = upTo === undefined ? and(eq(collabUpdates.documentId, row.id), gt(collabUpdates.seq, row.snapshotSeq)) : and(eq(collabUpdates.documentId, row.id), gt(collabUpdates.seq, row.snapshotSeq), lte(collabUpdates.seq, upTo));
  return db.select({ seq: collabUpdates.seq, update: collabUpdates.update, actor: collabUpdates.actor }).from(collabUpdates).where(where).orderBy(asc(collabUpdates.seq));
}

/** Accounts that sent updates in (after, upTo]: a checkpoint's contributors. Opening a document is not contributing. */
export async function contributorsBetween(db: Drizzle, documentId: number, after: number, upTo: number): Promise<number[]> {
  const rows = await db.selectDistinct({ actor: collabUpdates.actor, authors: collabUpdates.authors }).from(collabUpdates)
    .where(and(eq(collabUpdates.documentId, documentId), gt(collabUpdates.seq, after), lte(collabUpdates.seq, upTo)));
  return [...new Set(rows.flatMap((row) => [row.actor, ...(row.authors ?? [])]))].filter((actor): actor is number => typeof actor === "number");
}

/**
 * Fold updates up to `seq` into the snapshot, in one transaction. Updates
 * after a checkpoint's sequence are kept until that checkpoint is
 * materialized, so contributors can still be attributed.
 */
export async function compact(db: Drizzle, documentId: number, snapshot: Uint8Array, seq: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select({ materializedSeq: collabDocuments.materializedSeq }).from(collabDocuments).where(eq(collabDocuments.id, documentId)).for("update");
    if (!row) return;
    await tx.update(collabDocuments).set({ snapshot, snapshotSeq: seq }).where(and(eq(collabDocuments.id, documentId), sql`${collabDocuments.snapshotSeq} < ${seq}`));
    await tx.delete(collabUpdates).where(and(eq(collabUpdates.documentId, documentId), lte(collabUpdates.seq, Math.min(seq, row.materializedSeq))));
  });
}

export async function markMaterialized(db: Drizzle, documentId: number, seq: number, version: number | null): Promise<void> {
  await db.update(collabDocuments).set({ materializedSeq: seq, materializedVersion: version, materializedAt: new Date() })
    .where(and(eq(collabDocuments.id, documentId), sql`${collabDocuments.materializedSeq} <= ${seq}`));
}

export async function retireDocument(db: Drizzle, documentId: number, reason: string): Promise<void> {
  await db.update(collabDocuments).set({ state: "retired", retiredAt: new Date(), retiredReason: reason.slice(0, 32) }).where(eq(collabDocuments.id, documentId));
  await notifyCollab(db, { type: "retired", documentId });
}

export const COLLAB_CHANNEL = "byline_collab";
/** Which of these shared drafts are still in use. */
export async function stillActive(db: Drizzle, documentIds: number[]): Promise<Set<number>> {
  const rows = await db.select({ id: collabDocuments.id }).from(collabDocuments).where(and(inArray(collabDocuments.id, documentIds), eq(collabDocuments.state, "active")));
  return new Set(rows.map((row) => row.id));
}

export type CollabNotice = { type: "retired"; documentId: number } | { type: "appended"; documentId: number; seq: number } | { type: "access"; storyId: number } | { type: "news"; storyId: number; news: "suggestions" | "comments" | "drafts" } | { type: "materialized"; documentId: number; seq: number; version: number | null };

/** Tell everyone with this Story open that something beside the draft changed. */
export const notifyNews = (db: Drizzle, storyId: number, news: "suggestions" | "comments" | "drafts") => notifyCollab(db, { type: "news", storyId, news });

/** Tell every collaboration process (PostgreSQL LISTEN/NOTIFY; delivered on commit). */
export async function notifyCollab(db: Drizzle, notice: CollabNotice): Promise<void> {
  await db.execute(sql`select pg_notify(${COLLAB_CHANNEL}, ${JSON.stringify(notice)})`);
}
