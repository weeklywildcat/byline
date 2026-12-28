import type { PostgresAdapterArgs } from "@payloadcms/db-postgres";
import type { SerializedNode, SuggestionKind } from "@byline/editor/passages";
import { index, integer, jsonb, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

/**
 * Suggestions, named versions and alternative drafts
 * (docs/collaborative-writing.md). Private newsroom records in PostgreSQL
 * tables of their own, like the shared documents they sit beside: never a
 * Payload collection, never in REST, GraphQL or a public projection. The
 * accepted article stays clean; nothing here is part of it until accepted.
 */

const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const provenance = () => ({ origin: varchar("origin", { length: 12 }).$type<"direct" | "integration" | "system">().notNull(), application: jsonb("application") });

export const SUGGESTION_STATUSES = ["pending", "accepted", "rejected", "withdrawn", "conflicted"] as const;
export type SuggestionStatus = (typeof SUGGESTION_STATUSES)[number];

/** Suggestions made together, for one reason: an app's edit, or a named set. */
export const storyChangesets = pgTable("byline_story_changesets", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").notNull(),
  title: varchar("title", { length: 200 }).notNull(),
  note: text("note"),
  /** The saved version it was written against. */
  baseVersion: integer("base_version"),
  author: integer("author"),
  ...provenance(),
  createdAt: at("created_at").notNull().defaultNow()
}, (table) => [index("byline_story_changesets_story").on(table.storyId)]);

export const storySuggestions = pgTable("byline_story_suggestions", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").notNull(),
  changesetId: integer("changeset_id").references(() => storyChangesets.id, { onDelete: "set null" }),
  /** The shared document the passage ids belong to. */
  generation: varchar("generation", { length: 36 }).notNull(),
  passages: jsonb("passages").$type<string[]>().notNull(),
  /** For a new passage: the one it follows (null: the start), and what that said, to find it again in a replaced document. */
  after: varchar("after_passage", { length: 40 }),
  afterNode: jsonb("after_node").$type<SerializedNode>(),
  kind: varchar("kind", { length: 12 }).$type<SuggestionKind>().notNull(),
  base: jsonb("base").$type<SerializedNode[]>().notNull(),
  proposed: jsonb("proposed").$type<SerializedNode[]>().notNull(),
  baseVersion: integer("base_version"),
  /** Why, in the author's words. */
  note: text("note"),
  status: varchar("status", { length: 12 }).$type<SuggestionStatus>().notNull().default("pending"),
  /** Why it couldn't be applied. */
  reason: varchar("reason", { length: 12 }).$type<"missing" | "edited" | "blocks">(),
  author: integer("author"),
  ...provenance(),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
  decidedBy: integer("decided_by"),
  decidedAt: at("decided_at"),
  decidedApplication: jsonb("decided_application"),
  /** The saved version that has it, once accepted. */
  decidedVersion: integer("decided_version")
}, (table) => [
  index("byline_story_suggestions_story").on(table.storyId, table.status),
  index("byline_story_suggestions_changeset").on(table.changesetId)
]);

/** A version someone named, or that something still depends on. Never pruned (retention.ts). */
export const storyCheckpoints = pgTable("byline_story_checkpoints", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").notNull(),
  versionId: integer("version_id").notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  createdBy: integer("created_by"),
  ...provenance(),
  createdAt: at("created_at").notNull().defaultNow()
}, (table) => [uniqueIndex("byline_story_checkpoints_version").on(table.versionId), index("byline_story_checkpoints_story").on(table.storyId)]);

export const ALTERNATIVE_STATUSES = ["open", "submitted", "merged", "archived"] as const;
export type AlternativeStatus = (typeof ALTERNATIVE_STATUSES)[number];
export type DraftContent = { body: { root: SerializedNode }; fields: Record<string, unknown> };

/** Another draft of the same Story, kept beside it until it is merged or put away. */
export const storyAlternatives = pgTable("byline_story_alternatives", {
  id: serial("id").primaryKey(),
  storyId: integer("story_id").notNull(),
  name: varchar("name", { length: 120 }).notNull(),
  note: text("note"),
  status: varchar("status", { length: 12 }).$type<AlternativeStatus>().notNull().default("open"),
  author: integer("author"),
  ...provenance(),
  /** The saved version it started from, and its content: what a merge compares both drafts to. */
  baseVersion: integer("base_version").notNull(),
  base: jsonb("base").$type<DraftContent>().notNull(),
  content: jsonb("content").$type<DraftContent>().notNull(),
  createdAt: at("created_at").notNull().defaultNow(),
  updatedAt: at("updated_at").notNull().defaultNow(),
  closedBy: integer("closed_by"),
  closedAt: at("closed_at"),
  mergedVersion: integer("merged_version")
}, (table) => [index("byline_story_alternatives_story").on(table.storyId, table.status)]);

type SchemaHook = NonNullable<PostgresAdapterArgs["beforeSchemaInit"]>[number];
export const addWritingTables: SchemaHook = ({ schema }) => ({
  ...schema, tables: { ...schema.tables, byline_story_changesets: storyChangesets, byline_story_suggestions: storySuggestions, byline_story_checkpoints: storyCheckpoints, byline_story_alternatives: storyAlternatives }
});
