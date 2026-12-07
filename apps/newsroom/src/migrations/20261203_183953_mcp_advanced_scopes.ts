import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "byline_mcp_codes" ADD COLUMN "publish_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_codes" ADD COLUMN "reporting_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_codes" ADD COLUMN "manage_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "publish_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "reporting_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "manage_enabled" boolean DEFAULT false NOT NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "byline_mcp_codes" DROP COLUMN "publish_enabled";
  ALTER TABLE "byline_mcp_codes" DROP COLUMN "reporting_enabled";
  ALTER TABLE "byline_mcp_codes" DROP COLUMN "manage_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "publish_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "reporting_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "manage_enabled";`)
}
