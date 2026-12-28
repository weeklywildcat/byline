import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_notifications_push_state" AS ENUM('none', 'pending', 'sent', 'failed', 'skipped');
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'liveDesk';
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'assignmentBlocked';
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'storyPublished';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'deliver-push' BEFORE 'send-due-digest';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'deliver-push' BEFORE 'send-due-digest';
  CREATE TABLE "push_subscriptions" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"user_id" integer NOT NULL,
  	"endpoint" varchar NOT NULL,
  	"p256dh" varchar NOT NULL,
  	"auth" varchar NOT NULL,
  	"label" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "notifications" ADD COLUMN "push_state" "enum_notifications_push_state" DEFAULT 'none';
  ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");
  CREATE UNIQUE INDEX "push_subscriptions_endpoint_idx" ON "push_subscriptions" USING btree ("endpoint");
  CREATE INDEX "push_subscriptions_updated_at_idx" ON "push_subscriptions" USING btree ("updated_at");
  CREATE INDEX "push_subscriptions_created_at_idx" ON "push_subscriptions" USING btree ("created_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DELETE FROM "notifications" WHERE "kind" IN ('liveDesk', 'assignmentBlocked', 'storyPublished');
  DELETE FROM "payload_jobs" WHERE "task_slug" = 'deliver-push';
  DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'deliver-push';
  DROP TABLE "push_subscriptions" CASCADE;
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE text;
  DROP TYPE "public"."enum_notifications_kind";
  CREATE TYPE "public"."enum_notifications_kind" AS ENUM('storyAssignments', 'readyForReview', 'storyReturned', 'mediaAssignments', 'highPriorityTasks', 'appointments', 'publishingFailures', 'dueDigest', 'transcriptReady', 'distributionAssignments', 'distributionApproval', 'distributionFailures', 'frontPageFailures', 'reviewComplete', 'reviewRouting', 'taskAssignments');
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE "public"."enum_notifications_kind" USING "kind"::"public"."enum_notifications_kind";
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'prepare-publication-media', 'prepare-public-snapshot', 'deploy-public-site', 'advance-public-revision', 'scan-content-health', 'refresh-video-facts', 'deliver-notification', 'send-due-digest', 'deliver-mcp-events', 'activate-front-page', 'schedulePublish');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'prepare-publication-media', 'prepare-public-snapshot', 'deploy-public-site', 'advance-public-revision', 'scan-content-health', 'refresh-video-facts', 'deliver-notification', 'send-due-digest', 'deliver-mcp-events', 'activate-front-page', 'schedulePublish');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  ALTER TABLE "notifications" DROP COLUMN "push_state";
  DROP TYPE "public"."enum_notifications_push_state";`)
}
