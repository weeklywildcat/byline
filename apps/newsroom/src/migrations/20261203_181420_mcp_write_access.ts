import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "byline_mcp_operations" (
    "key" varchar(64) PRIMARY KEY NOT NULL,
    "input_hash" varchar(64) NOT NULL,
    "result" jsonb,
    "expires_at" timestamp with time zone NOT NULL
  );

  ALTER TABLE "byline_mcp_codes" ADD COLUMN "write_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "write_enabled" boolean DEFAULT false NOT NULL;
  CREATE INDEX "byline_mcp_operations_expiry" ON "byline_mcp_operations" USING btree ("expires_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "byline_mcp_operations" CASCADE;
  ALTER TABLE "byline_mcp_codes" DROP COLUMN "write_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "write_enabled";`)
}
