import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_notifications_kind" ADD VALUE 'taskAssignments';
  ALTER TABLE "tasks" ADD COLUMN "blocked_reason" varchar;
  ALTER TABLE "tasks" ADD COLUMN "created_by_id" integer;
  ALTER TABLE "appointments" ADD COLUMN "blocked_reason" varchar;
  ALTER TABLE "production_assignments" ADD COLUMN "blocked_reason" varchar;
  ALTER TABLE "tasks" ADD CONSTRAINT "tasks_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "tasks_created_by_idx" ON "tasks" USING btree ("created_by_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "tasks" DROP CONSTRAINT "tasks_created_by_id_users_id_fk";
  DELETE FROM "notifications" WHERE "kind" = 'taskAssignments';
  DELETE FROM "tasks_rels" WHERE "path" = 'acknowledgedBy';
  DELETE FROM "appointments_rels" WHERE "path" = 'acknowledgedBy';
  DELETE FROM "production_assignments_rels" WHERE "path" = 'acknowledgedBy';
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE text;
  DROP TYPE "public"."enum_notifications_kind";
  CREATE TYPE "public"."enum_notifications_kind" AS ENUM('storyAssignments', 'readyForReview', 'storyReturned', 'mediaAssignments', 'highPriorityTasks', 'appointments', 'publishingFailures', 'dueDigest', 'transcriptReady', 'distributionAssignments', 'distributionApproval', 'distributionFailures', 'frontPageFailures', 'reviewComplete', 'reviewRouting');
  ALTER TABLE "notifications" ALTER COLUMN "kind" SET DATA TYPE "public"."enum_notifications_kind" USING "kind"::"public"."enum_notifications_kind";
  DROP INDEX "tasks_created_by_idx";
  ALTER TABLE "tasks" DROP COLUMN "blocked_reason";
  ALTER TABLE "tasks" DROP COLUMN "created_by_id";
  ALTER TABLE "appointments" DROP COLUMN "blocked_reason";
  ALTER TABLE "production_assignments" DROP COLUMN "blocked_reason";`)
}
