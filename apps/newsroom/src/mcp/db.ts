import type { PostgresAdapter, PostgresAdapterArgs } from "@payloadcms/db-postgres";
import { index, integer, pgTable, timestamp, varchar } from "drizzle-orm/pg-core";
import type { Payload } from "payload";

/** Credentials are private infrastructure, never Payload collections, API records or snapshots.
 * Only SHA-256 digests of cryptographically random codes/tokens are persisted. */
export const mcpCodes = pgTable("byline_mcp_codes", {
  codeHash: varchar("code_hash", { length: 64 }).primaryKey(),
  userId: integer("user_id").notNull(),
  clientId: varchar("client_id", { length: 100 }).notNull(),
  redirectUri: varchar("redirect_uri", { length: 500 }).notNull(),
  challenge: varchar("challenge", { length: 43 }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [index("byline_mcp_codes_expiry").on(table.expiresAt)]);

export const mcpGrants = pgTable("byline_mcp_grants", {
  id: varchar("id", { length: 36 }).primaryKey(),
  userId: integer("user_id").notNull(),
  clientId: varchar("client_id", { length: 100 }).notNull(),
  accessHash: varchar("access_hash", { length: 64 }).unique(),
  refreshHash: varchar("refresh_hash", { length: 64 }).unique(),
  accessExpiresAt: timestamp("access_expires_at", { withTimezone: true, mode: "date" }).notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
}, (table) => [index("byline_mcp_grants_user").on(table.userId), index("byline_mcp_grants_expiry").on(table.expiresAt)]);

type SchemaHook = NonNullable<PostgresAdapterArgs["beforeSchemaInit"]>[number];
export const addMcpTables: SchemaHook = ({ schema }) => ({
  ...schema, tables: { ...schema.tables, byline_mcp_codes: mcpCodes, byline_mcp_grants: mcpGrants }
});
export const mcpDb = (payload: Payload) => (payload.db as unknown as Pick<PostgresAdapter, "drizzle">).drizzle;
