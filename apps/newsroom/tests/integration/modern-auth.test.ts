import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { isoCBOR } from "@simplewebauthn/server/helpers";
import { getPayload, handleEndpoints, type Payload, type SanitizedConfig } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "@payloadcms/db-postgres";
import { drizzleFor } from "../../src/publication-media/state";

const origin = "https://desk.example.test";
const password = "byline-integration-password-123";
const passkeys = "/api/byline/auth/passkeys", dbsc = "/api/byline/auth/dbsc";
let payload: Payload, config: SanitizedConfig;
let userId: number;
const email = "reporter@example.test", otherEmail = "other@example.test";
const b64 = (data: object) => Buffer.from(JSON.stringify(data)).toString("base64url");
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest();
const cookiePair = (response: Response, name: string) => response.headers.getSetCookie().find(value => value.startsWith(name + "="))?.split(";")[0] ?? "";
const authCookie = (response: Response) => cookiePair(response, payload.config.cookiePrefix + "-token");
const passkeyCookie = (response: Response) => cookiePair(response, "__Host-byline-passkey-challenge");
function claims(cookie: string) { return JSON.parse(Buffer.from(cookie.split("=")[1].split(".")[1], "base64url").toString("utf8")); }

async function call(path: string, data?: unknown, cookies = "", headers: Record<string, string> = {}, method = "POST") {
  return handleEndpoints({ config, request: new Request(origin + path, { method, headers: {
    origin, "sec-fetch-site": "same-origin", ...(cookies ? { cookie: cookies } : {}),
    ...(data === undefined ? {} : { "content-type": "application/json" }), ...headers,
  }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) }) });
}
async function login(account = email) {
  const response = await call("/api/users/login", { email: account, password });
  expect(response.status).toBe(200);
  return authCookie(response);
}

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!); url.pathname += "_modern_auth";
  process.env.DATABASE_URL = url.toString();
  process.env.BYLINE_NEWSROOM_URL = origin;
  process.env.BYLINE_PASSKEYS_ENABLED = "1";
  process.env.BYLINE_DBSC_ENABLED = "1";
  config = await (await import("../../src/payload.config")).default;
  payload = await getPayload({ config });
  const user = await payload.create({ collection: "users", data: { name: "Reporter", email, password, role: "administrator", enabled: true } });
  userId = user.id;
  await payload.create({ collection: "users", data: { name: "Other", email: otherEmail, password, role: "staff", enabled: true } });
});
afterAll(async () => { await payload?.db.destroy?.(); });

const authenticator = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicJwk = authenticator.publicKey.export({ format: "jwk" });
const credentialId = randomBytes(32);
const id = credentialId.toString("base64url");

function registration(challenge: string) {
  const cose = isoCBOR.encode(new Map<any, any>([[1, 2], [3, -7], [-1, 1], [-2, Buffer.from(publicJwk.x!, "base64url")], [-3, Buffer.from(publicJwk.y!, "base64url")]]));
  const len = Buffer.alloc(2); len.writeUInt16BE(credentialId.length);
  const authData = Buffer.concat([hash(new URL(origin).hostname), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), len, credentialId, cose]);
  const attestationObject = isoCBOR.encode(new Map<any, any>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]));
  return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: {
    clientDataJSON: b64({ type: "webauthn.create", challenge, origin, crossOrigin: false }),
    attestationObject: Buffer.from(attestationObject).toString("base64url"),
  }};
}
function assertion(challenge: string, counter = 1, webOrigin = origin, flags = 0x05) {
  const counterBytes = Buffer.alloc(4); counterBytes.writeUInt32BE(counter);
  const authData = Buffer.concat([hash(new URL(origin).hostname), Buffer.from([flags]), counterBytes]);
  const client = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: webOrigin, crossOrigin: false }));
  return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response: {
    clientDataJSON: client.toString("base64url"), authenticatorData: authData.toString("base64url"),
    signature: sign("sha256", Buffer.concat([authData, hash(client)]), authenticator.privateKey).toString("base64url"),
    userHandle: Buffer.from(`byline-user:${userId}`).toString("base64url"),
  }};
}
async function signWithKey(counter: number, webOrigin = origin, flags = 0x05) {
  const challenge = await call(passkeys + "/options", {});
  expect(challenge.status).toBe(200);
  const options = await challenge.json();
  return { cookie: passkeyCookie(challenge), credential: assertion(options.challenge, counter, webOrigin, flags) };
}

describe("passkeys use native sessions and original account permissions", () => {
  it("enrolls only from a fresh authenticated personal-device session, using a real attestation and one-time challenge", async () => {
    expect((await call(passkeys + "/register/options", {})).status).toBe(403);
    const auth = await login();
    expect((await call(passkeys + "/register/options", {}, auth, { "sec-ch-ua-platform": '"Chrome OS"' })).status).toBe(403);
    expect((await call(passkeys + "/register/options", {}, auth, { origin: "https://wrong.example.test" })).status).toBe(403);
    const response = await call(passkeys + "/register/options", {}, auth);
    expect(response.status).toBe(200);
    const options = await response.json();
    expect(options.authenticatorSelection.userVerification).toBe("required");
    const data = { credential: registration(options.challenge), name: "Personal Mac" };
    const cookie = auth + "; " + passkeyCookie(response);
    expect((await call(passkeys + "/register/verify", data, cookie)).status).toBe(201);
    expect((await call(passkeys + "/register/verify", data, cookie)).status).toBe(401);
    const list = await (await call(passkeys + "/list", {}, auth)).json();
    expect(list.keys).toHaveLength(1);
    expect(list.keys[0].name).toBe("Personal Mac");
    expect(list.keys[0].publicKey).toBeUndefined();
    const otherAuth = await login(otherEmail);
    expect((await (await call(passkeys + "/list", {}, otherAuth)).json()).keys).toEqual([]);
    await call(passkeys + "/remove", { id }, otherAuth);
    expect((await (await call(passkeys + "/list", {}, auth)).json()).keys).toHaveLength(1);
  });
  it("rejects wrong browser challenge, origin, missing user verification, and replays", async () => {
    const challenge = await signWithKey(1, "https://wrong.example.test");
    expect((await call(passkeys + "/verify", { credential: challenge.credential }, challenge.cookie)).status).toBe(401);
    const unverified = await signWithKey(1, origin, 0x01);
    expect((await call(passkeys + "/verify", { credential: unverified.credential }, unverified.cookie)).status).toBe(401);
    const attempt = await signWithKey(1);
    expect((await call(passkeys + "/verify", { credential: attempt.credential })).status).toBe(401);
    const result = await call(passkeys + "/verify", { credential: attempt.credential }, attempt.cookie);
    expect(result.status).toBe(200);
    const auth = authCookie(result);
    expect((await (await call("/api/users/me", undefined, auth, {}, "GET")).json()).user.id).toBe(userId);
    expect((await call(passkeys + "/verify", { credential: attempt.credential }, attempt.cookie)).status).toBe(401);
    expect((await call("/api/users/logout", undefined, auth)).status).toBe(200);
    expect((await (await call("/api/users/me", undefined, auth, {}, "GET")).json()).user).toBeNull();
  });
  it("rejects stale enrollment and revoked passkeys", async () => {
    const auth = await login();
    await (await drizzleFor(payload)).execute(sql`update users_sessions set created_at = now() - interval '10 minutes' where id = ${claims(auth).sid}`);
    expect((await call(passkeys + "/register/options", {}, auth)).status).toBe(403);
    expect((await call(passkeys + "/remove", { id }, auth)).status).toBe(200);
    const attempt = await signWithKey(2);
    expect((await call(passkeys + "/verify", { credential: attempt.credential }, attempt.cookie)).status).toBe(401);
  });
});

const device = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
function proof(challenge: string, registration = false, key = device) {
  const header = b64({ typ: "dbsc+jwt", alg: "ES256", ...(registration ? { jwk: key.publicKey.export({ format: "jwk" }) } : {}) });
  const value = header + "." + b64({ jti: challenge });
  return value + "." + sign("sha256", Buffer.from(value), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
}
describe("DBSC experimental device session", () => {
  it("requires a fresh login and proof before issuing a short native cookie, verifies renewal and revocation", async () => {
    const start = await call(dbsc + "/login", { email, password });
    expect(start.status).toBe(202);
    expect(authCookie(start)).toBe("");
    const challenge = /challenge="([^"]+)"/.exec(start.headers.get("secure-session-registration")!)![1];
    const nonce = cookiePair(start, "__Host-byline-dbsc-pending");
    const registration = { "secure-session-response": proof(challenge, true) };
    expect((await call(dbsc + "/register", undefined, "", registration)).status).toBe(401);
    const registered = await call(dbsc + "/register", undefined, nonce, registration);
    expect(registered.status).toBe(200);
    const settings = await registered.json();
    const auth = authCookie(registered), initial = claims(auth);
    expect(settings.session_identifier).toBe(initial.sid);
    expect(initial.exp - initial.iat).toBeLessThanOrEqual(300);
    expect((await call(dbsc + "/register", undefined, nonce, registration)).status).toBe(401);
    const me = await (await call("/api/users/me", undefined, auth, {}, "GET")).json();
    expect(me.user.id).toBe(userId);
    expect(me.exp - initial.iat).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 - 60);
    expect(me.exp - initial.iat).toBeLessThanOrEqual(7 * 24 * 60 * 60);
    const refresh = await call("/api/users/refresh-token", undefined, auth);
    expect(refresh.status).toBe(200);
    expect(authCookie(refresh)).toBe("");
    expect((await refresh.json()).refreshedToken).toBe(auth.split("=")[1]);
    const session = { "sec-secure-session-id": '"' + initial.sid + '"' };
    const challenged = await call(dbsc + "/refresh", undefined, "", session);
    expect(challenged.status).toBe(403);
    const value = /^"([^"]+)"/.exec(challenged.headers.get("secure-session-challenge")!)![1];
    expect((await call(dbsc + "/refresh", undefined, "", { ...session, "secure-session-response": proof(value, false, generateKeyPairSync("ec", { namedCurve: "prime256v1" })) })).status).toBe(401);
    const signed = { ...session, "secure-session-response": proof(value) };
    const renewed = await call(dbsc + "/refresh", undefined, "", signed);
    expect(renewed.status).toBe(200);
    expect(claims(authCookie(renewed)).sid).toBe(initial.sid);
    expect((await (await call("/api/users/me", undefined, authCookie(renewed), {}, "GET")).json()).exp).toBe(me.exp);
    expect((await call(dbsc + "/refresh", undefined, "", signed)).status).toBe(401);
    expect((await call("/api/users/logout", undefined, authCookie(renewed))).status).toBe(200);
    expect((await call(dbsc + "/refresh", undefined, "", session)).status).toBe(401);
  });
  it("uses the same seven-day deadline on Chromebooks even if registration omits the platform hint", async () => {
    const start = await call(dbsc + "/login", { email, password }, "", { "sec-ch-ua-platform": '"Chrome OS"' });
    expect(start.status).toBe(202);
    const challenge = /challenge="([^"]+)"/.exec(start.headers.get("secure-session-registration")!)![1];
    const nonce = cookiePair(start, "__Host-byline-dbsc-pending");
    const registered = await call(dbsc + "/register", undefined, nonce, { "secure-session-response": proof(challenge, true) });
    expect(registered.status).toBe(200);
    const auth = authCookie(registered), initial = claims(auth);
    const me = await (await call("/api/users/me", undefined, auth, {}, "GET")).json();
    expect(me.exp - initial.iat).toBeGreaterThan(7 * 24 * 60 * 60 - 60);
    expect(me.exp - initial.iat).toBeLessThanOrEqual(7 * 24 * 60 * 60);
    expect(initial.exp - initial.iat).toBeLessThanOrEqual(300);
    expect((await call("/api/users/logout", undefined, auth)).status).toBe(200);
  });
  it("keeps ordinary sign-in working when the pilot is disabled", async () => {
    process.env.BYLINE_DBSC_ENABLED = "0";
    try {
      expect((await call(dbsc + "/login", { email, password })).status).toBe(403);
      expect(await login()).toBeTruthy();
    } finally { process.env.BYLINE_DBSC_ENABLED = "1"; }
  });
});

describe("ordinary newsroom sessions", () => {
  it("issues and renews seven-day native sessions on both personal devices and Chromebooks", async () => {
    const platforms: Record<string, string>[] = [{}, { "sec-ch-ua-platform": '"Chrome OS"' }];
    for (const headers of platforms) {
      const response = await call("/api/users/login", { email, password }, "", headers);
      expect(response.status).toBe(200);
      const auth = authCookie(response), initial = claims(auth);
      expect(initial.exp - initial.iat).toBe(7 * 24 * 60 * 60);
      const refresh = await call("/api/users/refresh-token", undefined, auth, headers);
      expect(refresh.status).toBe(200);
      const renewed = authCookie(refresh), fresh = claims(renewed);
      expect(fresh.sid).toBe(initial.sid);
      expect(fresh.exp - fresh.iat).toBe(7 * 24 * 60 * 60);
      expect((await call("/api/users/logout", undefined, renewed, headers)).status).toBe(200);
    }
  });
});
