import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "byline_mcp_codes" ADD COLUMN "polls_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_codes" ADD COLUMN "poll_results_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "polls_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "poll_results_enabled" boolean DEFAULT false NOT NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "byline_mcp_codes" DROP COLUMN "polls_enabled";
  ALTER TABLE "byline_mcp_codes" DROP COLUMN "poll_results_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "polls_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "poll_results_enabled";`)
}
