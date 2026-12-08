import { sql } from "@payloadcms/db-postgres";
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from "@simplewebauthn/server";
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Endpoint, PayloadRequest } from "payload";
import { generateCookie, parseCookies } from "payload/shared";
import { requestUser } from "../access/user";
import { inTransaction, lockRow } from "../db/locks";
import { drizzleFor } from "../publication-media/state";
import { isChromebook } from "./chromebook";
import { PASSKEY, dbscConfig, passkeyConfig } from "./modern-config";
import { authResponse, consumeChallenge, createChallenge, freshId, isRandomId, nativeCookie, newNativeSession, sessionUser, sidOf, queryRows } from "./modern-session";
import { beginDeviceBinding } from "./dbsc-endpoints";

type Key = { id: string; user_id: number; public_key: string; counter: number | string; name: string; created_at: string; last_used_at: string | null };
const cookieName = (secure: boolean) => `${secure ? "__Host-" : ""}byline-passkey-challenge`;
const cookie = (secure: boolean, value?: string) => generateCookie<false>({
  name: cookieName(secure), value, secure, httpOnly: true, sameSite: "Strict", path: "/",
  expires: new Date(value ? Date.now() + 300_000 : 0), returnCookieAsObject: false,
});
const userHandle = (id: number) => Buffer.from(`byline-user:${id}`).toString("base64url");
const validCredentialId = (id: unknown): id is string => typeof id === "string" && id.length <= 2048 && /^[A-Za-z0-9_-]+$/.test(id);
const fail = () => authResponse(401, { error: "Passkey sign-in could not be completed. Try again or use another sign-in method." });

function configFor(req: PayloadRequest) {
  const config = passkeyConfig();
  return config && req.headers.get("origin") === config.origin && !isChromebook(req.headers) ? config : null;
}
async function recentSession(req: PayloadRequest) {
  const user = requestUser(req), sid = sidOf(req);
  if (!user || !sid) return null;
  const db = await drizzleFor(req.payload, req);
  const recent = await db.execute(sql`select 1 from users_sessions where id = ${sid} and _parent_id = ${user.id}
    and created_at > now() - interval '5 minutes' and expires_at > now()`);
  return recent.rows.length ? { id: Number(user.id), sid } : null;
}
async function keysFor(req: PayloadRequest, id: number) {
  const db = await drizzleFor(req.payload, req);
  return await queryRows<Key>(db, sql`select id, user_id, public_key, counter, name, created_at, last_used_at
    from byline_passkeys where user_id = ${id} order by created_at desc`);
}
async function consume(req: PayloadRequest, secure: boolean, kind: string, binding: string) {
  const challenge = parseCookies(req.headers).get(cookieName(secure));
  return isRandomId(challenge) && await consumeChallenge(req, kind, challenge, binding) ? challenge : null;
}

export const passkeyEndpoints: Endpoint[] = [
  { path: `${PASSKEY}/options`, method: "post", handler: async req => {
    const config = configFor(req);
    if (!config || requestUser(req)) return authResponse(403, {});
    const challenge = freshId();
    const options = await generateAuthenticationOptions({ rpID: config.rpID, challenge: Buffer.from(challenge, "base64url"), userVerification: "required" });
    await createChallenge(req, "passkey-login", challenge, "");
    return authResponse(200, options, { "Set-Cookie": cookie(config.secure, challenge) });
  }},
  { path: `${PASSKEY}/verify`, method: "post", handler: async req => {
    const config = configFor(req);
    if (!config || requestUser(req)) return authResponse(403, {});
    try {
      const challenge = await consume(req, config.secure, "passkey-login", "");
      if (!challenge) return fail();
      const data = await req.json?.();
      const assertion = data?.credential as AuthenticationResponseJSON;
      if (!validCredentialId(assertion?.id) || (data.dbsc === true && !dbscConfig())) return fail();
      return await inTransaction(req, async () => {
        const db = await drizzleFor(req.payload, req);
        // Lock the account before the authenticator (registration/revocation
        // use the same order), then advance its signature counter atomically.
        const found = (await queryRows<Pick<Key, "user_id">>(db, sql`select user_id from byline_passkeys where id = ${assertion.id}`))[0];
        if (!found) return fail();
        await lockRow(req, "users", found.user_id);
        const key = (await queryRows<Key>(db, sql`select * from byline_passkeys where id = ${assertion.id} for update`))[0];
        if (!key || assertion.response?.userHandle !== userHandle(key.user_id)) return fail();
        const user = await sessionUser(req, key.user_id);
        const result = await verifyAuthenticationResponse({ response: assertion, expectedChallenge: challenge,
          expectedOrigin: config.origin, expectedRPID: config.rpID, requireUserVerification: true,
          credential: { id: key.id, publicKey: Uint8Array.from(Buffer.from(key.public_key, "base64url")), counter: Number(key.counter) } });
        if (!result.verified) return fail();
        await db.execute(sql`update byline_passkeys set counter = ${result.authenticationInfo.newCounter}, last_used_at = now() where id = ${key.id}`);
        const headers = new Headers({ "Set-Cookie": cookie(config.secure) });
        const sid = await newNativeSession(req, user);
        if (data.dbsc === true) {
          const binding = await beginDeviceBinding(req, user.id, sid);
          if (!binding) return authResponse(403, {});
          headers.set("Secure-Session-Registration", binding.get("Secure-Session-Registration")!);
          for (const value of binding.getSetCookie()) headers.append("Set-Cookie", value);
          return authResponse(202, { binding: true }, headers);
        }
        headers.append("Set-Cookie", await nativeCookie(req, user, sid));
        return authResponse(200, {}, headers);
      });
    } catch { return fail(); }
  }},
  { path: `${PASSKEY}/list`, method: "post", handler: async req => {
    const config = configFor(req), user = requestUser(req);
    if (!config || !user || !sidOf(req)) return authResponse(403, {});
    return authResponse(200, { keys: (await keysFor(req, Number(user.id))).map(key => ({
      id: key.id, name: key.name, createdAt: key.created_at, lastUsedAt: key.last_used_at,
    })), canEnroll: Boolean(await recentSession(req)) });
  }},
  { path: `${PASSKEY}/register/options`, method: "post", handler: async req => {
    const config = configFor(req), recent = await recentSession(req);
    if (!config || !recent) return authResponse(403, {});
    const user = await sessionUser(req, recent.id);
    const existing = await keysFor(req, user.id);
    if (existing.length >= 10) return authResponse(409, {});
    const challenge = freshId();
    const options = await generateRegistrationOptions({ rpName: "Byline", rpID: config.rpID,
      userName: user.email, userDisplayName: user.name, userID: Buffer.from(userHandle(user.id), "base64url"),
      challenge: Buffer.from(challenge, "base64url"), attestationType: "none",
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
      excludeCredentials: existing.map(key => ({ id: key.id })),
    });
    await createChallenge(req, "passkey-register", challenge, recent.sid);
    return authResponse(200, options, { "Set-Cookie": cookie(config.secure, challenge) });
  }},
  { path: `${PASSKEY}/register/verify`, method: "post", handler: async req => {
    const config = configFor(req), recent = await recentSession(req);
    if (!config || !recent) return authResponse(403, {});
    try {
      const challenge = await consume(req, config.secure, "passkey-register", recent.sid);
      if (!challenge) return fail();
      const data = await req.json?.();
      const name = typeof data?.name === "string" ? data.name.trim().slice(0, 80) : "";
      if (!name || !validCredentialId(data?.credential?.id)) return authResponse(400, {});
      const verified = await verifyRegistrationResponse({ response: data.credential as RegistrationResponseJSON,
        expectedChallenge: challenge, expectedOrigin: config.origin, expectedRPID: config.rpID, requireUserVerification: true });
      if (!verified.verified || !verified.registrationInfo) return fail();
      const credential = verified.registrationInfo.credential;
      return await inTransaction(req, async () => {
        await lockRow(req, "users", recent.id);
        if (!await recentSession(req)) return authResponse(403, {});
        await sessionUser(req, recent.id);
        if ((await keysFor(req, recent.id)).length >= 10) return authResponse(409, {});
        const db = await drizzleFor(req.payload, req);
        const result = await db.execute(sql`insert into byline_passkeys (id, user_id, public_key, counter, name, created_at)
          values (${credential.id}, ${recent.id}, ${Buffer.from(credential.publicKey).toString("base64url")}, ${credential.counter}, ${name}, now())
          on conflict (id) do nothing returning id`);
        return authResponse(result.rows.length ? 201 : 409, {}, { "Set-Cookie": cookie(config.secure) });
      });
    } catch { return fail(); }
  }},
  { path: `${PASSKEY}/remove`, method: "post", handler: async req => {
    const config = configFor(req), user = requestUser(req);
    if (!config || !user || !sidOf(req)) return authResponse(403, {});
    const data = await req.json?.();
    if (!validCredentialId(data?.id)) return authResponse(400, {});
    await inTransaction(req, async () => {
      await lockRow(req, "users", user.id);
      const db = await drizzleFor(req.payload, req);
      await db.execute(sql`delete from byline_passkeys where id = ${data.id} and user_id = ${user.id}`);
    });
    return authResponse(200, {});
  }},
];
