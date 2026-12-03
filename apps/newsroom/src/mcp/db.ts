import type { PostgresAdapter, PostgresAdapterArgs } from "@payloadcms/db-postgres";
import { boolean, index, integer, jsonb, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";
import type { Payload } from "payload";

/** Credentials are private infrastructure, never Payload collections, API records or snapshots.
 * Only SHA-256 digests of cryptographically random codes/tokens are persisted. */
export const mcpCodes = pgTable("byline_mcp_codes", {
  codeHash: varchar("code_hash", { length: 64 }).primaryKey(),
  userId: integer("user_id").notNull(),
  clientId: varchar("client_id", { length: 100 }).notNull(),
  writeEnabled: boolean("write_enabled").notNull().default(false),
  publishEnabled: boolean("publish_enabled").notNull().default(false),
  reportingEnabled: boolean("reporting_enabled").notNull().default(false),
  manageEnabled: boolean("manage_enabled").notNull().default(false),
  pollsEnabled: boolean("polls_enabled").notNull().default(false),
  pollResultsEnabled: boolean("poll_results_enabled").notNull().default(false),
  redirectUri: varchar("redirect_uri", { length: 500 }).notNull(),
  challenge: varchar("challenge", { length: 43 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [index("byline_mcp_codes_expiry").on(table.expiresAt)]);

export const mcpGrants = pgTable("byline_mcp_grants", {
  id: varchar("id", { length: 36 }).primaryKey(),
  userId: integer("user_id").notNull(),
  clientId: varchar("client_id", { length: 100 }).notNull(),
  writeEnabled: boolean("write_enabled").notNull().default(false),
  publishEnabled: boolean("publish_enabled").notNull().default(false),
  reportingEnabled: boolean("reporting_enabled").notNull().default(false),
  manageEnabled: boolean("manage_enabled").notNull().default(false),
  pollsEnabled: boolean("polls_enabled").notNull().default(false),
  pollResultsEnabled: boolean("poll_results_enabled").notNull().default(false),
  accessHash: varchar("access_hash", { length: 64 }).unique(),
  refreshHash: varchar("refresh_hash", { length: 64 }).unique(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true, mode: "date" }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [index("byline_mcp_grants_user").on(table.userId), index("byline_mcp_grants_expiry").on(table.expiresAt)]);

/** Mutation receipts hold only the bounded result (IDs and revision/state),
 * never an OAuth token, draft text, or the original input. They commit in
 * the very same Payload transaction as the editorial operation. */
export const mcpOperations = pgTable("byline_mcp_operations", {
  key: varchar("key", { length: 64 }).primaryKey(),
  inputHash: varchar("input_hash", { length: 64 }).notNull(),
  result: jsonb("result").$type<Record<string, unknown>>(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull()
}, (table) => [index("byline_mcp_operations_expiry").on(table.expiresAt)]);

type SchemaHook = NonNullable<PostgresAdapterArgs["beforeSchemaInit"]>[number];
export const addMcpTables: SchemaHook = ({ schema }) => ({
  ...schema, tables: { ...schema.tables, byline_mcp_codes: mcpCodes, byline_mcp_grants: mcpGrants, byline_mcp_operations: mcpOperations }
});
export const mcpDb = (payload: Payload) => (payload.db as unknown as Pick<PostgresAdapter, "drizzle">).drizzle;
