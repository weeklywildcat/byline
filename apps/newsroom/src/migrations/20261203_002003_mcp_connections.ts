import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "byline_mcp_codes" (
    "code_hash" varchar(64) PRIMARY KEY NOT NULL,
    "user_id" integer NOT NULL,
    "client_id" varchar(100) NOT NULL,
    "redirect_uri" varchar(500) NOT NULL,
    "challenge" varchar(43) NOT NULL,
    "expires_at" timestamp with time zone NOT NULL
  );

  CREATE TABLE "byline_mcp_grants" (
    "id" varchar(36) PRIMARY KEY NOT NULL,
    "user_id" integer NOT NULL,
    "client_id" varchar(100) NOT NULL,
    "access_hash" varchar(64),
    "refresh_hash" varchar(64),
    "access_expires_at" timestamp with time zone NOT NULL,
    "expires_at" timestamp with time zone NOT NULL,
    "created_at" timestamp with time zone NOT NULL,
    CONSTRAINT "byline_mcp_grants_access_hash_unique" UNIQUE("access_hash"),
    CONSTRAINT "byline_mcp_grants_refresh_hash_unique" UNIQUE("refresh_hash")
  );

  CREATE INDEX "byline_mcp_codes_expiry" ON "byline_mcp_codes" USING btree ("expires_at");
  CREATE INDEX "byline_mcp_grants_user" ON "byline_mcp_grants" USING btree ("user_id");
  CREATE INDEX "byline_mcp_grants_expiry" ON "byline_mcp_grants" USING btree ("expires_at");`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "byline_mcp_codes" CASCADE;
  DROP TABLE "byline_mcp_grants" CASCADE;`)
}
