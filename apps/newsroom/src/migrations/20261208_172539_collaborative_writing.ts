import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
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
  	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "byline_collab_updates_document_id_seq_pk" PRIMARY KEY("document_id","seq")
  );
  
  ALTER TABLE "stories" ADD COLUMN "version_contributors" jsonb;
  ALTER TABLE "_stories_v" ADD COLUMN "version_version_contributors" jsonb;
  ALTER TABLE "story_plans" ADD COLUMN "collaborative" boolean DEFAULT false;
  ALTER TABLE "byline_collab_updates" ADD CONSTRAINT "byline_collab_updates_document_id_byline_collab_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."byline_collab_documents"("id") ON DELETE cascade ON UPDATE no action;
  CREATE UNIQUE INDEX "byline_collab_documents_active" ON "byline_collab_documents" USING btree ("story_id","doc_key") WHERE state = 'active';
  CREATE INDEX "byline_collab_documents_story" ON "byline_collab_documents" USING btree ("story_id");
  CREATE INDEX "byline_collab_updates_actor" ON "byline_collab_updates" USING btree ("document_id","actor");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // An active document can hold writing no Payload draft has yet. `collab:admin retire-all` saves and closes them first.
  await db.execute(sql`
   DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM "byline_collab_documents" WHERE "state" = 'active') THEN
      RAISE EXCEPTION 'Shared drafts are still open. Run "npm run collab:admin -w @byline/newsroom -- retire-all" before rolling this back.';
    END IF;
   END $$;`)
  await db.execute(sql`
   DROP TABLE "byline_collab_documents" CASCADE;
  DROP TABLE "byline_collab_updates" CASCADE;
  ALTER TABLE "stories" DROP COLUMN "version_contributors";
  ALTER TABLE "_stories_v" DROP COLUMN "version_version_contributors";
  ALTER TABLE "story_plans" DROP COLUMN "collaborative";`)
}
