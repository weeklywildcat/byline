import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

/**
 * Forward planning (docs/newsroom-coordination.md#phase-2): private event
 * plans and hashed per-person calendar feed tokens. A feed is removed with
 * its account (cascade), since its user is required.
 */
export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_event_plans_outputs_kind" AS ENUM('preview', 'live', 'photos', 'video', 'recap', 'social', 'newsletter', 'other');
  CREATE TYPE "public"."enum_event_plans_decision" AS ENUM('undecided', 'cover', 'skip');
  CREATE TABLE "event_plans_outputs" (
  	"_order" integer NOT NULL,
  	"_parent_id" integer NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"kind" "enum_event_plans_outputs_kind" DEFAULT 'recap' NOT NULL,
  	"story_id" integer,
  	"note" varchar
  );
  
  CREATE TABLE "event_plans" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"event_id" integer,
  	"title" varchar,
  	"start_at" timestamp(3) with time zone,
  	"end_at" timestamp(3) with time zone,
  	"all_day" boolean DEFAULT false,
  	"location" varchar,
  	"decision" "enum_event_plans_decision" DEFAULT 'undecided' NOT NULL,
  	"lead_id" integer,
  	"section_id" integer,
  	"collection_id" integer,
  	"notes" varchar,
  	"seen_start_at" timestamp(3) with time zone,
  	"seen_status" varchar,
  	"created_by_id" integer,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "calendar_feeds" (
  	"id" serial PRIMARY KEY NOT NULL,
  	"user_id" integer NOT NULL,
  	"token_hash" varchar NOT NULL,
  	"last_used_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "event_plans_outputs" ADD CONSTRAINT "event_plans_outputs_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "event_plans_outputs" ADD CONSTRAINT "event_plans_outputs_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."event_plans"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "event_plans" ADD CONSTRAINT "event_plans_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "event_plans" ADD CONSTRAINT "event_plans_lead_id_users_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "event_plans" ADD CONSTRAINT "event_plans_section_id_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."sections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "event_plans" ADD CONSTRAINT "event_plans_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "event_plans" ADD CONSTRAINT "event_plans_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "calendar_feeds" ADD CONSTRAINT "calendar_feeds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "event_plans_outputs_order_idx" ON "event_plans_outputs" USING btree ("_order");
  CREATE INDEX "event_plans_outputs_parent_id_idx" ON "event_plans_outputs" USING btree ("_parent_id");
  CREATE INDEX "event_plans_outputs_story_idx" ON "event_plans_outputs" USING btree ("story_id");
  CREATE UNIQUE INDEX "event_plans_event_idx" ON "event_plans" USING btree ("event_id");
  CREATE INDEX "event_plans_start_at_idx" ON "event_plans" USING btree ("start_at");
  CREATE INDEX "event_plans_decision_idx" ON "event_plans" USING btree ("decision");
  CREATE INDEX "event_plans_lead_idx" ON "event_plans" USING btree ("lead_id");
  CREATE INDEX "event_plans_section_idx" ON "event_plans" USING btree ("section_id");
  CREATE INDEX "event_plans_collection_idx" ON "event_plans" USING btree ("collection_id");
  CREATE INDEX "event_plans_created_by_idx" ON "event_plans" USING btree ("created_by_id");
  CREATE INDEX "event_plans_updated_at_idx" ON "event_plans" USING btree ("updated_at");
  CREATE INDEX "event_plans_created_at_idx" ON "event_plans" USING btree ("created_at");
  CREATE UNIQUE INDEX "calendar_feeds_user_idx" ON "calendar_feeds" USING btree ("user_id");
  CREATE UNIQUE INDEX "calendar_feeds_token_hash_idx" ON "calendar_feeds" USING btree ("token_hash");
  CREATE INDEX "calendar_feeds_updated_at_idx" ON "calendar_feeds" USING btree ("updated_at");
  CREATE INDEX "calendar_feeds_created_at_idx" ON "calendar_feeds" USING btree ("created_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "event_plans_outputs" CASCADE;
  DROP TABLE "event_plans" CASCADE;
  DROP TABLE "calendar_feeds" CASCADE;
  DROP TYPE "public"."enum_event_plans_outputs_kind";
  DROP TYPE "public"."enum_event_plans_decision";`)
}
