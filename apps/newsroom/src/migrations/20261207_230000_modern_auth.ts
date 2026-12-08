import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "byline_passkeys" (
    "id" text PRIMARY KEY NOT NULL,
    "user_id" integer NOT NULL,
    "public_key" text NOT NULL,
    "counter" bigint NOT NULL,
    "name" varchar(80) NOT NULL,
    "created_at" timestamp with time zone NOT NULL,
    "last_used_at" timestamp with time zone
  );

  CREATE TABLE "byline_auth_challenges" (
    "id" varchar(64) PRIMARY KEY NOT NULL,
    "kind" varchar(24) NOT NULL,
    "binding" text NOT NULL,
    "expires_at" timestamp with time zone NOT NULL
  );

  CREATE TABLE "byline_dbsc_sessions" (
    "id" varchar(64) PRIMARY KEY NOT NULL,
    "user_id" integer NOT NULL,
    "public_key" jsonb NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "challenge" varchar(64),
    "challenge_expires_at" timestamp with time zone
  );

  CREATE INDEX "byline_passkeys_user" ON "byline_passkeys" USING btree ("user_id");
  CREATE INDEX "byline_auth_challenges_expiry" ON "byline_auth_challenges" USING btree ("expires_at");
  CREATE INDEX "byline_dbsc_sessions_expiry" ON "byline_dbsc_sessions" USING btree ("expires_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "byline_passkeys" CASCADE;
  DROP TABLE "byline_auth_challenges" CASCADE;
  DROP TABLE "byline_dbsc_sessions" CASCADE;`)
}
