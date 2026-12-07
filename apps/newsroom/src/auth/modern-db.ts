import type { PostgresAdapterArgs } from "@payloadcms/db-postgres";
import { bigint, index, integer, jsonb, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";

const time = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

// Private infrastructure, not collections. No credential material is exposed by
// Payload's generic REST API, public snapshots or account read operations.
export const passkeys = pgTable("byline_passkeys", {
  id: text("id").primaryKey(),
  userId: integer("user_id").notNull(),
  publicKey: text("public_key").notNull(),
  counter: bigint("counter", { mode: "number" }).notNull(),
  name: varchar("name", { length: 80 }).notNull(),
  createdAt: time("created_at").notNull(),
  lastUsedAt: time("last_used_at"),
}, table => [index("byline_passkeys_user").on(table.userId)]);

export const authChallenges = pgTable("byline_auth_challenges", {
  id: varchar("id", { length: 64 }).primaryKey(),
  kind: varchar("kind", { length: 24 }).notNull(),
  binding: text("binding").notNull(),
  expiresAt: time("expires_at").notNull(),
}, table => [index("byline_auth_challenges_expiry").on(table.expiresAt)]);

export const dbscSessions = pgTable("byline_dbsc_sessions", {
  id: varchar("id", { length: 64 }).primaryKey(),
  userId: integer("user_id").notNull(),
  publicKey: jsonb("public_key").notNull(),
  expiresAt: time("expires_at").notNull(),
  challenge: varchar("challenge", { length: 64 }),
  challengeExpiresAt: time("challenge_expires_at"),
}, table => [index("byline_dbsc_sessions_expiry").on(table.expiresAt)]);

type SchemaHook = NonNullable<PostgresAdapterArgs["beforeSchemaInit"]>[number];
export const addModernAuthTables: SchemaHook = ({ schema }) => ({
  ...schema, tables: { ...schema.tables, byline_passkeys: passkeys, byline_auth_challenges: authChallenges, byline_dbsc_sessions: dbscSessions },
});
