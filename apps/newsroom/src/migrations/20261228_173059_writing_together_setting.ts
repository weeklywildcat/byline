import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_story_flow_writing_together" AS ENUM('on', 'pilot', 'off');
  ALTER TABLE "story_flow" ADD COLUMN "writing_together" "enum_story_flow_writing_together" DEFAULT 'on' NOT NULL;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "story_flow" DROP COLUMN "writing_together";
  DROP TYPE "public"."enum_story_flow_writing_together";`)
}
