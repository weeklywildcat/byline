import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_story_activity_historical_source" AS ENUM('ionos_wp', 'bell_wp');
  CREATE TYPE "public"."enum_story_activity_historical_evidence" AS ENUM('revision', 'recorded', 'unattributed', 'verified-media');
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'legacy-story-revised' BEFORE 'workflow-changed';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'legacy-deadline-changed' BEFORE 'workflow-changed';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'legacy-assignment-changed' BEFORE 'workflow-changed';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'legacy-coverage-added' BEFORE 'workflow-changed';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'legacy-coverage-removed' BEFORE 'workflow-changed';
  ALTER TABLE "story_activity" ADD COLUMN "historical_key" varchar;
  ALTER TABLE "story_activity" ADD COLUMN "historical_source" "enum_story_activity_historical_source";
  ALTER TABLE "story_activity" ADD COLUMN "historical_evidence" "enum_story_activity_historical_evidence";
  ALTER TABLE "story_activity" ADD COLUMN "historical_batch" varchar;
  ALTER TABLE "story_activity" ADD COLUMN "historical_imported_at" timestamp(3) with time zone;
  CREATE UNIQUE INDEX "story_activity_historical_key_idx" ON "story_activity" USING btree ("historical_key");
  CREATE INDEX "story_activity_historical_batch_idx" ON "story_activity" USING btree ("historical_batch");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Remove imported rows before narrowing the enum or discarding their provenance. Native rows are untouched.
  await db.execute(sql`DELETE FROM "story_activity" WHERE "historical_key" IS NOT NULL;`)
  await db.execute(sql`
   ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE text;
  DROP TYPE "public"."enum_story_activity_action";
  CREATE TYPE "public"."enum_story_activity_action" AS ENUM('story-created', 'workflow-changed', 'editor-changed', 'contributors-changed', 'version-restored', 'url-changed', 'task-created', 'task-completed', 'task-reopened', 'task-assigned', 'source-added', 'source-updated', 'appointment-added', 'appointment-updated', 'appointment-completed', 'production-added', 'production-changed', 'publication-scheduled', 'publication-rescheduled', 'publication-cancelled', 'story-published', 'story-unpublished', 'correction-added', 'correction-updated', 'correction-removed', 'homepage-featured', 'recording-captured', 'file-captured', 'transcript-completed', 'transcript-imported', 'quote-verified', 'off-record-override', 'material-made-confidential', 'material-made-normal', 'live-submitted', 'live-published-from-field', 'live-queued-sent', 'live-publishers-changed', 'live-published', 'live-mode-changed', 'live-coverage-started', 'live-coverage-resumed', 'live-coverage-ended', 'review-submitted', 'review-resubmitted', 'review-claimed', 'review-changes-requested', 'review-step-approved', 'review-approved', 'review-stale', 'review-reassigned', 'review-override', 'review-routing-failed', 'review-cancelled', 'comment-added', 'distribution-assigned', 'distribution-ready', 'distribution-posted', 'distribution-failed', 'distribution-skipped', 'project-created', 'project-task-created', 'project-task-completed', 'project-task-reopened', 'milestone-reached', 'decision-recorded', 'media-uploaded', 'media-updated', 'poll-created', 'poll-published', 'data-project-created', 'data-project-published');
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE "public"."enum_story_activity_action" USING "action"::"public"."enum_story_activity_action";
  DROP INDEX "story_activity_historical_key_idx";
  DROP INDEX "story_activity_historical_batch_idx";
  ALTER TABLE "story_activity" DROP COLUMN "historical_key";
  ALTER TABLE "story_activity" DROP COLUMN "historical_source";
  ALTER TABLE "story_activity" DROP COLUMN "historical_evidence";
  ALTER TABLE "story_activity" DROP COLUMN "historical_batch";
  ALTER TABLE "story_activity" DROP COLUMN "historical_imported_at";
  DROP TYPE "public"."enum_story_activity_historical_source";
  DROP TYPE "public"."enum_story_activity_historical_evidence";`)
}
