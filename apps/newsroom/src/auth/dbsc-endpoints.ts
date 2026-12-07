import type { JsonWebKey } from "node:crypto";
import { sql } from "@payloadcms/db-postgres";
import { APIError, type Endpoint, type PayloadRequest } from "payload";
import { generateCookie, parseCookies } from "payload/shared";
import { requestUser } from "../access/user";
import { inTransaction, lockRow } from "../db/locks";
import { drizzleFor } from "../publication-media/state";
import { DBSC, dbscConfig } from "./modern-config";
import { isChromebook } from "./chromebook";
import { authResponse, createChallenge, freshId, isRandomId, nativeCookie, sessionUser, sidOf, queryRows } from "./modern-session";
import { headerToken, verifyDbscProof } from "./dbsc-proof";

const prefix = "dbsc-";
const boundId = /^dbsc-[A-Za-z0-9_-]{43}$/;
const pendingCookie = "__Host-byline-dbsc-pending";
const lifetime = 5 * 60;
const personalSessionSeconds = 7 * 24 * 60 * 60;
type Bound = { id: string; user_id: number; public_key: JsonWebKey; expires_at: Date | string; challenge: string | null; challenge_expires_at: Date | string | null };

function pending(value?: string) {
  return generateCookie<false>({ name: pendingCookie, value, httpOnly: true, secure: true, sameSite: "Strict", path: "/",
    expires: new Date(value ? Date.now() + lifetime * 1000 : 0), returnCookieAsObject: false });
}
function pilot(req: PayloadRequest) {
  const origin = dbscConfig();
  if (!origin || req.headers.get("origin") !== origin.origin) return null;
  return origin;
}
function canProcessProof(req: PayloadRequest) {
  const origin = dbscConfig();
  const supplied = req.headers.get("origin");
  return origin && (!supplied || supplied === origin.origin || supplied === "null") ? origin : null;
}

/** Called only after successful password or passkey verification. The native
 * session exists but its token is NEVER sent to the browser. This avoids the
 * unbound-cookie replay window and the complexity of upgrading a live session.
 * A browser that cannot register can choose normal login instead. */
export async function beginDeviceBinding(req: PayloadRequest, userId: number, sid: string) {
  if (!pilot(req)) return null;
  const challenge = freshId(), nonce = freshId();
  // The opt-in is intended for personal devices. Preserve the ordinary
  // session deadline on detected ChromeOS devices, including when the
  // browser's later background registration has no platform hint. This is
  // a usability policy, not an attestation that a device is privately owned.
  const duration = isChromebook(req.headers) ? "standard" : "personal";
  await createChallenge(req, "dbsc-register", challenge, `${userId}:${sid}:${nonce}:${duration}`);
  return new Headers({
    "Secure-Session-Registration": `(ES256);path="${req.payload.config.routes.api}${DBSC}/register";challenge="${challenge}"`,
    "Set-Cookie": pending(nonce),
  });
}

function scope(req: PayloadRequest, origin: string, id: string) {
  return {
    session_identifier: id,
    refresh_url: `${req.payload.config.routes.api}${DBSC}/refresh`,
    scope: { origin, include_site: false, scope_specification: [] },
    credentials: [{ type: "cookie", name: `${req.payload.config.cookiePrefix}-token`, attributes: "Path=/; Secure; HttpOnly; SameSite=Lax" }],
  };
}
function secondsUntil(expiry: Date | string) {
  return Math.max(0, Math.min(lifetime, Math.floor((new Date(expiry).getTime() - Date.now()) / 1000)));
}
async function boundSession(req: PayloadRequest, id: string) {
  const db = await drizzleFor(req.payload, req);
  return (await queryRows<Bound>(db, sql`select b.* from byline_dbsc_sessions b
    join users_sessions s on s.id = b.id and s._parent_id = b.user_id
    join users u on u.id = b.user_id
    where b.id = ${id} and b.expires_at > now() and s.expires_at > now() and u.enabled = true`))[0];
}

export const dbscEndpoints: Endpoint[] = [
  { path: `${DBSC}/status`, method: "post", handler: async req => {
    if (!pilot(req)) return authResponse(403, {});
    const id = sidOf(req);
    return authResponse(200, { bound: Boolean(id && boundId.test(id) && await boundSession(req, id)) });
  }},
  { path: `${DBSC}/cancel`, method: "post", handler: async req => {
    if (!pilot(req)) return authResponse(403, {});
    const nonce = parseCookies(req.headers).get(pendingCookie);
    if (isRandomId(nonce)) {
      const db = await drizzleFor(req.payload);
      await db.execute(sql`delete from byline_auth_challenges where kind = 'dbsc-register' and split_part(binding, ':', 3) = ${nonce}`);
    }
    return authResponse(200, {}, { "Set-Cookie": pending() });
  }},
  { path: `${DBSC}/login`, method: "post", handler: async req => {
    if (!pilot(req) || requestUser(req)) return authResponse(403, {});
    try {
      const data = await req.json?.();
      if (typeof data?.email !== "string" || typeof data?.password !== "string" || data.email.length > 320 || data.password.length > 1024) return authResponse(400, {});
      // Use Payload's password validation, lockout and native session creation.
      const result = await req.payload.login({ collection: "users", data: { email: data.email, password: data.password }, req });
      if (!result.token || !result.user || result.user.enabled !== true) return authResponse(401, {});
      // This is a server-issued JWT which has never been returned to the client.
      const sid: unknown = JSON.parse(Buffer.from(result.token.split(".")[1], "base64url").toString("utf8")).sid;
      if (typeof sid !== "string") return authResponse(401, {});
      const headers = await beginDeviceBinding(req, result.user.id, sid);
      return headers ? authResponse(202, { binding: true }, headers) : authResponse(403, {});
    } catch { return authResponse(401, { error: "Could not sign in." }); }
  }},
  { path: `${DBSC}/register`, method: "post", handler: async req => {
    const origin = canProcessProof(req);
    const nonce = parseCookies(req.headers).get(pendingCookie);
    const proof = verifyDbscProof(req.headers.get("Secure-Session-Response"));
    if (!origin || !proof || !isRandomId(nonce) || requestUser(req)) return authResponse(401, {});
    try {
      // Atomic, single-use challenge consumption, tied to the browser's
      // pending cookie and the exact newly authenticated native session.
      const db = await drizzleFor(req.payload);
      const grant = (await queryRows<{ binding: string }>(db, sql`delete from byline_auth_challenges
        where id = ${proof.challenge} and kind = 'dbsc-register' and expires_at > now()
          and split_part(binding, ':', 3) = ${nonce} returning binding`))[0];
      if (!grant) return authResponse(401, {});
      const [uid, sid, , duration] = grant.binding.split(":");
      const userId = Number(uid);
      if (!Number.isSafeInteger(userId) || !sid) return authResponse(401, {});
      return await inTransaction(req, async () => {
        await lockRow(req, "users", userId);
        const user = await sessionUser(req, userId);
        const tx = await drizzleFor(req.payload, req);
        const id = prefix + freshId();
        // Extend only the newly rotated, proof-bound session, not the
        // original login grant or any ordinary bearer session. The deadline
        // stays fixed during renewals. Legacy pending grants stay standard.
        const extendedExpiry = duration === "personal"
          ? sql`now() + (${personalSessionSeconds} * interval '1 second')` : sql`expires_at`;
        const updated = (await queryRows<{ expires_at: Date | string }>(tx, sql`update users_sessions set id = ${id}, expires_at = ${extendedExpiry}
          where id = ${sid} and _parent_id = ${userId} and expires_at > now()
          returning expires_at`))[0];
        if (!updated || secondsUntil(updated.expires_at) <= 0) throw new APIError("Session expired.", 401);
        await tx.execute(sql`delete from byline_dbsc_sessions where expires_at <= now()`);
        await tx.execute(sql`insert into byline_dbsc_sessions (id, user_id, public_key, expires_at)
          values (${id}, ${userId}, ${JSON.stringify(proof.publicKey)}::jsonb, ${updated.expires_at})`);
        const headers = new Headers({ "Set-Cookie": pending() });
        headers.append("Set-Cookie", await nativeCookie(req, user, id, secondsUntil(updated.expires_at)));
        return authResponse(200, scope(req, origin.origin, id), headers);
      });
    } catch { return authResponse(401, {}); }
  }},
  { path: `${DBSC}/refresh`, method: "post", handler: async req => {
    if (!canProcessProof(req)) return authResponse(401, {});
    const id = headerToken(req.headers.get("Sec-Secure-Session-Id"), boundId);
    if (!id) return authResponse(401, {});
    try {
      return await inTransaction(req, async () => {
        const found = await boundSession(req, id);
        if (!found || (requestUser(req) && sidOf(req) !== id)) return authResponse(401, {});
        await lockRow(req, "users", found.user_id);
        const db = await drizzleFor(req.payload, req);
        const locked = (await queryRows<Bound>(db, sql`select * from byline_dbsc_sessions where id = ${id} for update`))[0];
        if (!locked || !await boundSession(req, id)) return authResponse(401, {});
        const raw = req.headers.get("Secure-Session-Response");
        if (!raw) {
          // Reuse a recent outstanding challenge so concurrent requests do not
          // invalidate each other. Successful verification consumes it once.
          const challenge = locked.challenge && locked.challenge_expires_at && new Date(locked.challenge_expires_at).getTime() > Date.now()
            ? locked.challenge : freshId();
          if (challenge !== locked.challenge) await db.execute(sql`update byline_dbsc_sessions
            set challenge = ${challenge}, challenge_expires_at = now() + interval '1 minute' where id = ${id}`);
          return authResponse(403, {}, { "Secure-Session-Challenge": `"${challenge}";id="${id}"` });
        }
        const proof = verifyDbscProof(raw, locked.public_key);
        if (!proof || proof.challenge !== locked.challenge || !locked.challenge_expires_at ||
            new Date(locked.challenge_expires_at).getTime() <= Date.now()) return authResponse(401, {});
        const user = await sessionUser(req, found.user_id);
        const seconds = secondsUntil(locked.expires_at);
        if (seconds <= 0) return authResponse(401, {});
        await db.execute(sql`update byline_dbsc_sessions set challenge = null, challenge_expires_at = null where id = ${id}`);
        return new Response(null, { status: 200, headers: { "Cache-Control": "private, no-store",
          "Set-Cookie": await nativeCookie(req, user, id, seconds) } });
      });
    } catch { return authResponse(503, {}); }
  }},
];

/** Payload's browser session timer uses /me and /refresh-token. Report the
 * logical deadline, not the short cookie's deadline. The latter can only be
 * extended by DBSC proof, never by the normal refresh endpoint. */
export async function logicalBoundExpiry(req: PayloadRequest): Promise<number | undefined> {
  const id = sidOf(req);
  if (!id || !boundId.test(id)) return undefined;
  const bound = await boundSession(req, id);
  if (!bound || bound.user_id !== req.user?.id) throw new APIError("Session expired.", 403);
  return Math.floor(new Date(bound.expires_at).getTime() / 1000);
}
export async function revokeDeviceBinding(req: PayloadRequest) {
  const id = sidOf(req);
  if (!id || !boundId.test(id)) return;
  await lockRow(req, "users", req.user!.id);
  const db = await drizzleFor(req.payload, req);
  await db.execute(sql`delete from byline_dbsc_sessions where id = ${id} and user_id = ${req.user!.id}`);
}
