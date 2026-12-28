import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "byline_mcp_event_subscriptions" RENAME COLUMN "story_id" TO "resource_id";
  ALTER TABLE "byline_mcp_event_deliveries" RENAME COLUMN "story_id" TO "resource_id";
  DROP INDEX "byline_mcp_event_subscriptions_match";
  ALTER TABLE "byline_mcp_event_subscriptions" ADD COLUMN "assigned_to_me" boolean DEFAULT false NOT NULL;
  CREATE INDEX "byline_mcp_event_subscriptions_match" ON "byline_mcp_event_subscriptions" USING btree ("name","resource_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   -- The first slice only understands these six story events. Dropping
  -- later subscriptions also deletes their pending deliveries via the FK,
  -- so no non-story resource ID is ever reinterpreted as a story ID.
  DELETE FROM "byline_mcp_event_subscriptions" WHERE "assigned_to_me" = true OR "name" NOT IN (
    'story-created', 'review-submitted', 'review-resubmitted', 'review-changes-requested', 'review-approved', 'story-published'
  );
  ALTER TABLE "byline_mcp_event_subscriptions" RENAME COLUMN "resource_id" TO "story_id";
  ALTER TABLE "byline_mcp_event_deliveries" RENAME COLUMN "resource_id" TO "story_id";
  DROP INDEX "byline_mcp_event_subscriptions_match";
  CREATE INDEX "byline_mcp_event_subscriptions_match" ON "byline_mcp_event_subscriptions" USING btree ("name","story_id");
  ALTER TABLE "byline_mcp_event_subscriptions" DROP COLUMN "assigned_to_me";`)
}
