import { randomBytes } from "node:crypto";
import { sql } from "@payloadcms/db-postgres";
import { APIError, getFieldsToSign, jwtSign, type PayloadRequest } from "payload";
import { addSessionToUser, generatePayloadCookie } from "payload/shared";
import { newsroomUser } from "../access/user";
import { drizzleFor } from "../publication-media/state";
import type { User } from "../payload-types";

export const freshId = () => randomBytes(32).toString("base64url");
export const isRandomId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{43}$/.test(id);
export const sidOf = (req: PayloadRequest): string | undefined => {
  const user = req.user as (User & { _sid?: string }) | null;
  return user?.collection === "users" && typeof user._sid === "string" ? user._sid : undefined;
};

export async function queryRows<T>(db: Awaited<ReturnType<typeof drizzleFor>>, query: unknown): Promise<T[]> {
  return (await db.execute(query)).rows as T[];
}

export function authResponse(status: number, body: object, headers?: HeadersInit) {
  const result = new Headers(headers);
  result.set("Cache-Control", "private, no-store");
  return Response.json(body, { status, headers: result });
}

export async function createChallenge(req: PayloadRequest, kind: string, id: string, binding: string) {
  const db = await drizzleFor(req.payload, req);
  await db.execute(sql`delete from byline_auth_challenges where expires_at <= now()`);
  await db.execute(sql`insert into byline_auth_challenges (id, kind, binding, expires_at)
    values (${id}, ${kind}, ${binding}, now() + interval '5 minutes')`);
}

// Consume before attempting verification, even on a failed assertion. Atomic
// deletion prevents replay across tabs, processes and simultaneous requests.
export async function consumeChallenge(req: PayloadRequest, kind: string, id: string, binding: string) {
  const db = await drizzleFor(req.payload);
  const result = await db.execute(sql`delete from byline_auth_challenges where id = ${id}
    and kind = ${kind} and binding = ${binding} and expires_at > now() returning id`);
  return result.rows.length === 1;
}

export async function sessionUser(req: PayloadRequest, id: number) {
  const doc = await req.payload.findByID({ collection: "users", id, depth: 0, req, overrideAccess: true, disableErrors: true });
  if (!doc || doc.enabled !== true || !newsroomUser(doc)) throw new APIError("Sign-in unavailable.", 401);
  return { ...doc, collection: "users" as const };
}

// All new authentication methods issue the same native Payload session and JWT,
// preserving user/role checks, logout, password reset and existing APIs.
export async function newNativeSession(req: PayloadRequest, doc: User & { collection: "users" }) {
  const collectionConfig = req.payload.collections.users.config;
  const { sid } = await addSessionToUser({ collectionConfig, payload: req.payload, req, user: doc });
  if (!sid) throw new Error("Payload did not create a session.");
  return sid;
}

export async function nativeCookie(req: PayloadRequest, user: User & { collection: "users" }, sid: string, seconds?: number) {
  const collectionConfig = req.payload.collections.users.config;
  const tokenExpiration = seconds ?? collectionConfig.auth.tokenExpiration;
  const { token } = await jwtSign({
    fieldsToSign: getFieldsToSign({ collectionConfig, email: user.email, sid, user }),
    secret: req.payload.secret, tokenExpiration,
  });
  return generatePayloadCookie({
    collectionAuthConfig: { ...collectionConfig.auth, tokenExpiration, ...(seconds !== undefined ? { cookies: { ...collectionConfig.auth.cookies, secure: true } } : {}) },
    cookiePrefix: req.payload.config.cookiePrefix, token,
  });
}
