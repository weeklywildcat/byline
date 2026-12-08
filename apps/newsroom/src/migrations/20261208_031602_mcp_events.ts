import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'deliver-mcp-events' BEFORE 'activate-front-page';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'deliver-mcp-events' BEFORE 'activate-front-page';
  CREATE TABLE "byline_mcp_event_subscriptions" (
  	"id" varchar(64) PRIMARY KEY NOT NULL,
  	"grant_id" varchar(36) NOT NULL,
  	"name" varchar(64) NOT NULL,
  	"story_id" integer,
  	"destination" jsonb NOT NULL,
  	"expires_at" timestamp with time zone NOT NULL
  );
  
  CREATE TABLE "byline_mcp_event_deliveries" (
  	"id" varchar(64) PRIMARY KEY NOT NULL,
  	"subscription_id" varchar(64) NOT NULL,
  	"story_id" integer NOT NULL,
  	"occurred_at" timestamp with time zone NOT NULL,
  	"attempts" integer DEFAULT 0 NOT NULL,
  	"next_at" timestamp with time zone NOT NULL
  );
  
  ALTER TABLE "byline_mcp_codes" ADD COLUMN "events_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_grants" ADD COLUMN "events_enabled" boolean DEFAULT false NOT NULL;
  ALTER TABLE "byline_mcp_event_subscriptions" ADD CONSTRAINT "byline_mcp_event_subscriptions_grant_id_byline_mcp_grants_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."byline_mcp_grants"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "byline_mcp_event_deliveries" ADD CONSTRAINT "byline_mcp_event_deliveries_subscription_id_byline_mcp_event_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."byline_mcp_event_subscriptions"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "byline_mcp_event_subscriptions_grant" ON "byline_mcp_event_subscriptions" USING btree ("grant_id");
  CREATE INDEX "byline_mcp_event_subscriptions_match" ON "byline_mcp_event_subscriptions" USING btree ("name","story_id");
  CREATE INDEX "byline_mcp_event_subscriptions_expiry" ON "byline_mcp_event_subscriptions" USING btree ("expires_at");
  CREATE INDEX "byline_mcp_event_deliveries_due" ON "byline_mcp_event_deliveries" USING btree ("next_at");
  CREATE INDEX "byline_mcp_event_deliveries_subscription" ON "byline_mcp_event_deliveries" USING btree ("subscription_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DELETE FROM "payload_jobs" WHERE "task_slug" = 'deliver-mcp-events';
  DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'deliver-mcp-events';
  DROP TABLE "byline_mcp_event_deliveries" CASCADE;
  DROP TABLE "byline_mcp_event_subscriptions" CASCADE;
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'prepare-publication-media', 'prepare-public-snapshot', 'deploy-public-site', 'advance-public-revision', 'scan-content-health', 'refresh-video-facts', 'deliver-notification', 'send-due-digest', 'activate-front-page', 'schedulePublish');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'prepare-publication-media', 'prepare-public-snapshot', 'deploy-public-site', 'advance-public-revision', 'scan-content-health', 'refresh-video-facts', 'deliver-notification', 'send-due-digest', 'activate-front-page', 'schedulePublish');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  ALTER TABLE "byline_mcp_codes" DROP COLUMN "events_enabled";
  ALTER TABLE "byline_mcp_grants" DROP COLUMN "events_enabled";`)
}
