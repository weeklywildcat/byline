import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'suggestions-made' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'suggestions-accepted' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'suggestions-rejected' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'conflict-resolved' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'version-named' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'passage-restored' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'alternative-created' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'alternative-submitted' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_story_activity_action" ADD VALUE 'alternative-merged' BEFORE 'comment-added';
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'mentions';
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'suggestions';
  ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'suggestionDecisions';
  CREATE TABLE "byline_collab_documents" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"story_id" integer NOT NULL,
  	"doc_key" varchar(64) NOT NULL,
  	"generation" varchar(36) NOT NULL,
  	"state" varchar(12) NOT NULL,
  	"schema_version" integer NOT NULL,
  	"base_version" integer,
  	"created_by" integer,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"snapshot" "bytea",
  	"snapshot_seq" bigint DEFAULT 0 NOT NULL,
  	"last_seq" bigint DEFAULT 0 NOT NULL,
  	"materialized_seq" bigint DEFAULT 0 NOT NULL,
  	"materialized_version" integer,
  	"materialized_at" timestamp with time zone,
  	"retired_at" timestamp with time zone,
  	"retired_reason" varchar(32)
  );
  
  CREATE TABLE "byline_collab_updates" (
  	"document_id" integer NOT NULL,
  	"seq" bigint NOT NULL,
  	"update" "bytea" NOT NULL,
  	"actor" integer,
  	"origin" varchar(12) NOT NULL,
  	"application" jsonb,
  	"authors" jsonb,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "byline_collab_updates_document_id_seq_pk" PRIMARY KEY("document_id","seq")
  );
  
  CREATE TABLE "byline_story_changesets" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"story_id" integer NOT NULL,
  	"title" varchar(200) NOT NULL,
  	"note" text,
  	"base_version" integer,
  	"author" integer,
  	"origin" varchar(12) NOT NULL,
  	"application" jsonb,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "byline_story_suggestions" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"story_id" integer NOT NULL,
  	"changeset_id" integer,
  	"generation" varchar(36) NOT NULL,
  	"passages" jsonb NOT NULL,
  	"after_passage" varchar(40),
  	"after_node" jsonb,
  	"kind" varchar(12) NOT NULL,
  	"base" jsonb NOT NULL,
  	"proposed" jsonb NOT NULL,
  	"base_version" integer,
  	"note" text,
  	"status" varchar(12) DEFAULT 'pending' NOT NULL,
  	"reason" varchar(12),
  	"author" integer,
  	"origin" varchar(12) NOT NULL,
  	"application" jsonb,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"decided_by" integer,
  	"decided_at" timestamp with time zone,
  	"decided_application" jsonb,
  	"decided_version" integer
  );
  
  CREATE TABLE "byline_story_checkpoints" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"story_id" integer NOT NULL,
  	"version_id" integer NOT NULL,
  	"name" varchar(120) NOT NULL,
  	"created_by" integer,
  	"origin" varchar(12) NOT NULL,
  	"application" jsonb,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "byline_story_alternatives" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"story_id" integer NOT NULL,
  	"name" varchar(120) NOT NULL,
  	"note" text,
  	"status" varchar(12) DEFAULT 'open' NOT NULL,
  	"author" integer,
  	"origin" varchar(12) NOT NULL,
  	"application" jsonb,
  	"base_version" integer NOT NULL,
  	"base" jsonb NOT NULL,
  	"content" jsonb NOT NULL,
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  	"closed_by" integer,
  	"closed_at" timestamp with time zone,
  	"merged_version" integer
  );
  
  ALTER TABLE "stories" ADD COLUMN "version_contributors" jsonb;
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_contributors" jsonb;
  ALTER TABLE "story_plans" ADD COLUMN "collaborative" boolean DEFAULT false;
  ALTER TABLE "story_notes" ADD COLUMN "on_draft" boolean DEFAULT false;
  ALTER TABLE "story_notes" ADD COLUMN "anchor" jsonb;
  ALTER TABLE "story_notes" ADD COLUMN "suggestion" numeric;
  ALTER TABLE "story_notes" ADD COLUMN "alternative" numeric;
  ALTER TABLE "byline_collab_updates" ADD CONSTRAINT "byline_collab_updates_document_id_byline_collab_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."byline_collab_documents"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "byline_story_suggestions" ADD CONSTRAINT "byline_story_suggestions_changeset_id_byline_story_changesets_id_fk" FOREIGN KEY ("changeset_id") REFERENCES "public"."byline_story_changesets"("id") ON DELETE set null ON UPDATE no action;
  CREATE UNIQUE INDEX "byline_collab_documents_active" ON "byline_collab_documents" USING btree ("story_id","doc_key") WHERE state = 'active';
  CREATE INDEX "byline_collab_documents_story" ON "byline_collab_documents" USING btree ("story_id");
  CREATE INDEX "byline_collab_updates_actor" ON "byline_collab_updates" USING btree ("document_id","actor");
  CREATE INDEX "byline_story_changesets_story" ON "byline_story_changesets" USING btree ("story_id");
  CREATE INDEX "byline_story_suggestions_story" ON "byline_story_suggestions" USING btree ("story_id","status");
  CREATE INDEX "byline_story_suggestions_changeset" ON "byline_story_suggestions" USING btree ("changeset_id");
  CREATE UNIQUE INDEX "byline_story_checkpoints_version" ON "byline_story_checkpoints" USING btree ("version_id");
  CREATE INDEX "byline_story_checkpoints_story" ON "byline_story_checkpoints" USING btree ("story_id");
  CREATE INDEX "byline_story_alternatives_story" ON "byline_story_alternatives" USING btree ("story_id","status");
  CREATE INDEX "story_notes_suggestion_idx" ON "story_notes" USING btree ("suggestion");
  CREATE INDEX "story_notes_alternative_idx" ON "story_notes" USING btree ("alternative");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // An active document can hold writing no Payload draft has yet. `collab:admin retire-all` saves and closes them first.
  // Locked until the tables are gone, so none can open between looking and dropping.
  await db.execute(sql`
   LOCK TABLE "byline_collab_documents" IN ACCESS EXCLUSIVE MODE;
   DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM "byline_collab_documents" WHERE "state" = 'active') THEN
      RAISE EXCEPTION 'Shared drafts are still open. Run "npm run collab:admin -w @byline/newsroom -- retire-all" before rolling this back.';
    END IF;
   END $$;`)
  await db.execute(sql`
   DELETE FROM "story_activity" WHERE "action" IN ('suggestions-made', 'suggestions-accepted', 'suggestions-rejected', 'conflict-resolved', 'version-named', 'passage-restored', 'alternative-created', 'alternative-submitted', 'alternative-merged');
  DELETE FROM "notifications" WHERE "kind" IN ('mentions', 'suggestions', 'suggestionDecisions');
  DROP TABLE "byline_collab_documents" CASCADE;
  DROP TABLE "byline_collab_updates" CASCADE;
  DROP TABLE "byline_story_changesets" CASCADE;
  DROP TABLE "byline_story_suggestions" CASCADE;
  DROP TABLE "byline_story_checkpoints" CASCADE;
  DROP TABLE "byline_story_alternatives" CASCADE;
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE text;
  DROP TYPE "public"."enum_story_activity_action";
  CREATE TYPE "public"."enum_story_activity_action" AS ENUM('story-created', 'legacy-story-revised', 'legacy-deadline-changed', 'legacy-assignment-changed', 'legacy-coverage-added', 'legacy-coverage-removed', 'workflow-changed', 'editor-changed', 'contributors-changed', 'version-restored', 'url-changed', 'task-created', 'task-completed', 'task-reopened', 'task-assigned', 'source-added', 'source-updated', 'appointment-added', 'appointment-updated', 'appointment-completed', 'production-added', 'production-changed', 'publication-scheduled', 'publication-rescheduled', 'publication-cancelled', 'story-published', 'story-unpublished', 'correction-added', 'correction-updated', 'correction-removed', 'homepage-featured', 'recording-captured', 'file-captured', 'transcript-completed', 'transcript-imported', 'quote-verified', 'off-record-override', 'material-made-confidential', 'material-made-normal', 'live-submitted', 'live-published-from-field', 'live-queued-sent', 'live-publishers-changed', 'live-published', 'live-mode-changed', 'live-coverage-started', 'live-coverage-resumed', 'live-coverage-ended', 'review-submitted', 'review-resubmitted', 'review-claimed', 'review-changes-requested', 'review-step-approved', 'review-approved', 'review-stale', 'review-reassigned', 'review-override', 'review-routing-failed', 'review-cancelled', 'comment-added', 'distribution-assigned', 'distribution-ready', 'distribution-posted', 'distribution-failed', 'distribution-skipped', 'project-created', 'project-task-created', 'project-task-completed', 'project-task-reopened', 'milestone-reached', 'decision-recorded', 'media-uploaded', 'media-updated', 'poll-created', 'poll-published', 'data-project-created', 'data-project-published');
  ALTER TABLE "story_activity" ALTER COLUMN "action" SET DATA TYPE "public"."enum_story_activity_action" USING "action"::"public"."enum_story_activity_action";
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE text;
  DROP TYPE "public"."enum_notifications_kind";
  CREATE TYPE "public"."enum_notifications_kind" AS ENUM('storyAssignments', 'readyForReview', 'storyReturned', 'mediaAssignments', 'highPriorityTasks', 'appointments', 'publishingFailures', 'dueDigest', 'transcriptReady', 'distributionAssignments', 'distributionApproval', 'distributionFailures', 'frontPageFailures', 'reviewComplete', 'reviewRouting', 'taskAssignments', 'liveDesk', 'assignmentBlocked', 'storyPublished');
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE "public"."enum_notifications_kind" USING "kind"::"public"."enum_notifications_kind";
  DROP INDEX "story_notes_suggestion_idx";
  DROP INDEX "story_notes_alternative_idx";
  ALTER TABLE "stories" DROP COLUMN "version_contributors";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_contributors";
  ALTER TABLE "story_plans" DROP COLUMN "collaborative";
  ALTER TABLE "story_notes" DROP COLUMN "on_draft";
  ALTER TABLE "story_notes" DROP COLUMN "anchor";
  ALTER TABLE "story_notes" DROP COLUMN "suggestion";
  ALTER TABLE "story_notes" DROP COLUMN "alternative";`)
}
