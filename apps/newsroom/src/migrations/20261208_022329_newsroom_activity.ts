import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_stories_version_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum_stories_version_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  CREATE TYPE "public"."enum__stories_v_version_version_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum__stories_v_version_version_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  CREATE TYPE "public"."enum_story_activity_subject" AS ENUM('media', 'poll', 'data-project', 'reporting-note', 'reporting-file', 'task', 'milestone', 'decision');
  CREATE TYPE "public"."enum_story_activity_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum_story_activity_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  CREATE TYPE "public"."enum_story_notes_replies_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum_story_notes_replies_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  CREATE TYPE "public"."enum_story_notes_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum_story_notes_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  CREATE TYPE "public"."enum_review_comments_origin" AS ENUM('direct', 'integration', 'system');
  CREATE TYPE "public"."enum_review_comments_application_icon" AS ENUM('chatgpt', 'claude', 'generic');
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE text;
  DROP TYPE "public"."enum_story_activity_action";
  CREATE TYPE "public"."enum_story_activity_action" AS ENUM('story-created', 'workflow-changed', 'editor-changed', 'contributors-changed', 'version-restored', 'url-changed', 'task-created', 'task-completed', 'task-reopened', 'task-assigned', 'source-added', 'source-updated', 'appointment-added', 'appointment-updated', 'appointment-completed', 'production-added', 'production-changed', 'publication-scheduled', 'publication-rescheduled', 'publication-cancelled', 'story-published', 'story-unpublished', 'correction-added', 'correction-updated', 'correction-removed', 'homepage-featured', 'recording-captured', 'file-captured', 'transcript-completed', 'transcript-imported', 'quote-verified', 'off-record-override', 'material-made-confidential', 'material-made-normal', 'live-submitted', 'live-published-from-field', 'live-queued-sent', 'live-publishers-changed', 'live-published', 'live-mode-changed', 'live-coverage-started', 'live-coverage-resumed', 'live-coverage-ended', 'review-submitted', 'review-resubmitted', 'review-claimed', 'review-changes-requested', 'review-step-approved', 'review-approved', 'review-stale', 'review-reassigned', 'review-override', 'review-routing-failed', 'review-cancelled', 'comment-added', 'distribution-assigned', 'distribution-ready', 'distribution-posted', 'distribution-failed', 'distribution-skipped', 'project-created', 'project-task-created', 'project-task-completed', 'project-task-reopened', 'milestone-reached', 'decision-recorded', 'media-uploaded', 'media-updated', 'poll-created', 'poll-published', 'data-project-created', 'data-project-published');
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE "public"."enum_story_activity_action" USING "action"::"public"."enum_story_activity_action";
  ALTER TABLE "story_activity" ALTER COLUMN "story_id" DROP NOT NULL;
  ALTER TABLE "stories" ADD COLUMN "version_origin" "enum_stories_version_origin";
  ALTER TABLE "stories" ADD COLUMN "version_application_client_id" varchar;
  ALTER TABLE "stories" ADD COLUMN "version_application_name" varchar;
  ALTER TABLE "stories" ADD COLUMN "version_application_icon" "enum_stories_version_application_icon";
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_origin" "enum__stories_v_version_version_origin";
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_application_client_id" varchar;
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_application_name" varchar;
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_application_icon" "enum__stories_v_version_version_application_icon";
  ALTER TABLE "story_activity" ADD COLUMN "project_id" integer;
  ALTER TABLE "story_activity" ADD COLUMN "record_key" varchar;
  ALTER TABLE "story_activity" ADD COLUMN "subject" "enum_story_activity_subject";
  ALTER TABLE "story_activity" ADD COLUMN "on_behalf_of_id" integer;
  ALTER TABLE "story_activity" ADD COLUMN "origin" "enum_story_activity_origin";
  ALTER TABLE "story_activity" ADD COLUMN "application_client_id" varchar;
  ALTER TABLE "story_activity" ADD COLUMN "application_name" varchar;
  ALTER TABLE "story_activity" ADD COLUMN "application_icon" "enum_story_activity_application_icon";
  ALTER TABLE "story_notes_replies" ADD COLUMN "origin" "enum_story_notes_replies_origin";
  ALTER TABLE "story_notes_replies" ADD COLUMN "application_client_id" varchar;
  ALTER TABLE "story_notes_replies" ADD COLUMN "application_name" varchar;
  ALTER TABLE "story_notes_replies" ADD COLUMN "application_icon" "enum_story_notes_replies_application_icon";
  ALTER TABLE "story_notes" ADD COLUMN "origin" "enum_story_notes_origin";
  ALTER TABLE "story_notes" ADD COLUMN "application_client_id" varchar;
  ALTER TABLE "story_notes" ADD COLUMN "application_name" varchar;
  ALTER TABLE "story_notes" ADD COLUMN "application_icon" "enum_story_notes_application_icon";
  ALTER TABLE "review_comments" ADD COLUMN "origin" "enum_review_comments_origin";
  ALTER TABLE "review_comments" ADD COLUMN "application_client_id" varchar;
  ALTER TABLE "review_comments" ADD COLUMN "application_name" varchar;
  ALTER TABLE "review_comments" ADD COLUMN "application_icon" "enum_review_comments_application_icon";
  ALTER TABLE "story_activity" ADD CONSTRAINT "story_activity_project_id_collections_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."collections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "story_activity" ADD CONSTRAINT "story_activity_on_behalf_of_id_users_id_fk" FOREIGN KEY ("on_behalf_of_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "story_activity_project_idx" ON "story_activity" USING btree ("project_id");
  CREATE INDEX "story_activity_action_idx" ON "story_activity" USING btree ("action");
  CREATE INDEX "story_activity_on_behalf_of_idx" ON "story_activity" USING btree ("on_behalf_of_id");
  CREATE INDEX "actor_createdAt_idx" ON "story_activity" USING btree ("actor_id","created_at");
  CREATE INDEX "project_createdAt_idx" ON "story_activity" USING btree ("project_id","created_at");
  CREATE INDEX "story_createdAt_idx" ON "story_activity" USING btree ("story_id","created_at");`)

  // Project activity used to be derived from the records themselves (docs/newsroom-activity.md#migration).
  // Carry that history into the log as it was: who the records name, when they say, and no origin,
  // because how those changes were made was never recorded. Nothing here is invented.
  await db.execute(sql`
  INSERT INTO "story_activity" ("project_id", "action", "actor_id", "record_id", "subject", "created_at", "updated_at")
    SELECT "id", 'project-created'::"enum_story_activity_action", "created_by_id", NULL, NULL, "created_at", "created_at"
    FROM "collections" WHERE "legacy_word_press_id" IS NULL;
  INSERT INTO "story_activity" ("project_id", "action", "actor_id", "record_id", "subject", "created_at", "updated_at")
    SELECT "collection_id", 'project-task-created'::"enum_story_activity_action", "created_by_id", "id", 'task'::"enum_story_activity_subject", "created_at", "created_at"
    FROM "tasks" WHERE "story_id" IS NULL AND "collection_id" IS NOT NULL;
  INSERT INTO "story_activity" ("project_id", "action", "actor_id", "record_id", "subject", "created_at", "updated_at")
    SELECT "collection_id", 'project-task-completed'::"enum_story_activity_action", NULL, "id", 'task'::"enum_story_activity_subject", "completed_at", "completed_at"
    FROM "tasks" WHERE "story_id" IS NULL AND "collection_id" IS NOT NULL AND "state" = 'completed' AND "completed_at" IS NOT NULL;
  INSERT INTO "story_activity" ("project_id", "action", "actor_id", "record_key", "subject", "created_at", "updated_at")
    SELECT "_parent_id", 'milestone-reached'::"enum_story_activity_action", "done_by_id", "id", 'milestone'::"enum_story_activity_subject", "done_at", "done_at"
    FROM "collections_milestones" WHERE "done" AND "done_at" IS NOT NULL;
  INSERT INTO "story_activity" ("project_id", "action", "actor_id", "record_key", "subject", "created_at", "updated_at")
    SELECT "_parent_id", 'decision-recorded'::"enum_story_activity_action", "decided_by_id", "id", 'decision'::"enum_story_activity_subject", "decided_at", "decided_at"
    FROM "collections_decisions" WHERE "decided_at" IS NOT NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // The earlier log held only story events: drop everything else before narrowing it again.
  await db.execute(sql`
  DELETE FROM "story_activity" WHERE "story_id" IS NULL OR "action" IN ('task-assigned', 'comment-added', 'project-created', 'project-task-created', 'project-task-completed', 'project-task-reopened', 'milestone-reached', 'decision-recorded', 'media-uploaded', 'media-updated', 'poll-created', 'poll-published', 'data-project-created', 'data-project-published');`)
  await db.execute(sql`
   ALTER TABLE "story_activity" DROP CONSTRAINT "story_activity_project_id_collections_id_fk";
  
  ALTER TABLE "story_activity" DROP CONSTRAINT "story_activity_on_behalf_of_id_users_id_fk";
  
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE text;
  DROP TYPE "public"."enum_story_activity_action";
  CREATE TYPE "public"."enum_story_activity_action" AS ENUM('story-created', 'story-published', 'story-unpublished', 'workflow-changed', 'editor-changed', 'contributors-changed', 'task-created', 'task-completed', 'task-reopened', 'source-added', 'source-updated', 'appointment-added', 'appointment-updated', 'appointment-completed', 'production-added', 'production-changed', 'publication-scheduled', 'publication-rescheduled', 'publication-cancelled', 'version-restored', 'url-changed', 'correction-added', 'correction-updated', 'correction-removed', 'recording-captured', 'file-captured', 'transcript-completed', 'transcript-imported', 'quote-verified', 'off-record-override', 'material-made-confidential', 'material-made-normal', 'live-submitted', 'live-published-from-field', 'live-queued-sent', 'live-publishers-changed', 'live-published', 'live-mode-changed', 'live-coverage-started', 'live-coverage-resumed', 'live-coverage-ended', 'homepage-featured', 'review-submitted', 'review-resubmitted', 'review-claimed', 'review-changes-requested', 'review-step-approved', 'review-approved', 'review-stale', 'review-reassigned', 'review-override', 'review-routing-failed', 'review-cancelled', 'distribution-assigned', 'distribution-ready', 'distribution-posted', 'distribution-failed', 'distribution-skipped');
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE "public"."enum_story_activity_action" USING "action"::"public"."enum_story_activity_action";
  DROP INDEX "story_activity_project_idx";
  DROP INDEX "story_activity_action_idx";
  DROP INDEX "story_activity_on_behalf_of_idx";
  DROP INDEX "actor_createdAt_idx";
  DROP INDEX "project_createdAt_idx";
  DROP INDEX "story_createdAt_idx";
  ALTER TABLE "story_activity" ALTER COLUMN "story_id" SET NOT NULL;
  ALTER TABLE "stories" DROP COLUMN "version_origin";
  ALTER TABLE "stories" DROP COLUMN "version_application_client_id";
  ALTER TABLE "stories" DROP COLUMN "version_application_name";
  ALTER TABLE "stories" DROP COLUMN "version_application_icon";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_origin";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_application_client_id";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_application_name";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_application_icon";
  ALTER TABLE "story_activity" DROP COLUMN "project_id";
  ALTER TABLE "story_activity" DROP COLUMN "record_key";
  ALTER TABLE "story_activity" DROP COLUMN "subject";
  ALTER TABLE "story_activity" DROP COLUMN "on_behalf_of_id";
  ALTER TABLE "story_activity" DROP COLUMN "origin";
  ALTER TABLE "story_activity" DROP COLUMN "application_client_id";
  ALTER TABLE "story_activity" DROP COLUMN "application_name";
  ALTER TABLE "story_activity" DROP COLUMN "application_icon";
  ALTER TABLE "story_notes_replies" DROP COLUMN "origin";
  ALTER TABLE "story_notes_replies" DROP COLUMN "application_client_id";
  ALTER TABLE "story_notes_replies" DROP COLUMN "application_name";
  ALTER TABLE "story_notes_replies" DROP COLUMN "application_icon";
  ALTER TABLE "story_notes" DROP COLUMN "origin";
  ALTER TABLE "story_notes" DROP COLUMN "application_client_id";
  ALTER TABLE "story_notes" DROP COLUMN "application_name";
  ALTER TABLE "story_notes" DROP COLUMN "application_icon";
  ALTER TABLE "review_comments" DROP COLUMN "origin";
  ALTER TABLE "review_comments" DROP COLUMN "application_client_id";
  ALTER TABLE "review_comments" DROP COLUMN "application_name";
  ALTER TABLE "review_comments" DROP COLUMN "application_icon";
  DROP TYPE "public"."enum_stories_version_origin";
  DROP TYPE "public"."enum_stories_version_application_icon";
  DROP TYPE "public"."enum__stories_v_version_version_origin";
  DROP TYPE "public"."enum__stories_v_version_version_application_icon";
  DROP TYPE "public"."enum_story_activity_subject";
  DROP TYPE "public"."enum_story_activity_origin";
  DROP TYPE "public"."enum_story_activity_application_icon";
  DROP TYPE "public"."enum_story_notes_replies_origin";
  DROP TYPE "public"."enum_story_notes_replies_application_icon";
  DROP TYPE "public"."enum_story_notes_origin";
  DROP TYPE "public"."enum_story_notes_application_icon";
  DROP TYPE "public"."enum_review_comments_origin";
  DROP TYPE "public"."enum_review_comments_application_icon";`)
}
