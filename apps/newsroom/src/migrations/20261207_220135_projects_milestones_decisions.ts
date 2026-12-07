import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Phase 3 of docs/newsroom-coordination.md: Projects (the `collections`
 * collection) gain milestones and an append-only decision log, and the
 * `operations` type for non-editorial work. Additive only. Going down turns
 * any `operations` Project into `other` before the enum shrinks.
 */

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_collections_type" ADD VALUE 'operations' BEFORE 'other';
  CREATE TABLE "collections_milestones" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar NOT NULL,
  	"day" varchar NOT NULL,
  	"done" boolean DEFAULT false,
  	"done_at" timestamp(3) with time zone,
  	"done_by_id" integer
  );
  
  CREATE TABLE "collections_decisions" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"text" varchar NOT NULL,
  	"decided_by_id" integer,
  	"decided_at" timestamp(3) with time zone
  );
  
  ALTER TABLE "collections_milestones" ADD CONSTRAINT "collections_milestones_done_by_id_users_id_fk" FOREIGN KEY ("done_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "collections_milestones" ADD CONSTRAINT "collections_milestones_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "collections_decisions" ADD CONSTRAINT "collections_decisions_decided_by_id_users_id_fk" FOREIGN KEY ("decided_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "collections_decisions" ADD CONSTRAINT "collections_decisions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "collections_milestones_order_idx" ON "collections_milestones" USING btree ("_order");
  CREATE INDEX "collections_milestones_parent_id_idx" ON "collections_milestones" USING btree ("_parent_id");
  CREATE INDEX "collections_milestones_done_by_idx" ON "collections_milestones" USING btree ("done_by_id");
  CREATE INDEX "collections_decisions_order_idx" ON "collections_decisions" USING btree ("_order");
  CREATE INDEX "collections_decisions_parent_id_idx" ON "collections_decisions" USING btree ("_parent_id");
  CREATE INDEX "collections_decisions_decided_by_idx" ON "collections_decisions" USING btree ("decided_by_id");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "collections_milestones" CASCADE;
  DROP TABLE "collections_decisions" CASCADE;
  ALTER TABLE "collections" ALTER COLUMN "type" SET DATA TYPE text;
  ALTER TABLE "collections" ALTER COLUMN "type" SET DEFAULT 'other'::text;
  UPDATE "collections" SET "type" = 'other' WHERE "type" = 'operations';
  DROP TYPE "public"."enum_collections_type";
  CREATE TYPE "public"."enum_collections_type" AS ENUM('event', 'ongoing', 'series', 'project', 'other');
  ALTER TABLE "collections" ALTER COLUMN "type" SET DEFAULT 'other'::"public"."enum_collections_type";
  ALTER TABLE "collections" ALTER COLUMN "type" SET DATA TYPE "public"."enum_collections_type" USING "type"::"public"."enum_collections_type";`)
}
