import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_story_flow_mode" AS ENUM('guided', 'open');
  CREATE TABLE "story_flow" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"mode" "enum_story_flow_mode" DEFAULT 'guided' NOT NULL,
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  `)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "story_flow" CASCADE;
  DROP TYPE "public"."enum_story_flow_mode";`)
}
