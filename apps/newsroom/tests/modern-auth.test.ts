import { generateKeyPairSync, sign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dbscConfig, passkeyConfig } from "../src/auth/modern-config";
import { verifyDbscProof } from "../src/auth/dbsc-proof";
import { chooseSavedPassword, supportsImmediateUI } from "../src/auth/quick-sign-in";
import { freshId } from "../src/auth/modern-session";

const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const jwk = key.publicKey.export({ format: "jwk" });
function jwt(challenge: string, header: object) {
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const input = b64(header) + "." + b64({ jti: challenge });
  return input + "." + sign("sha256", Buffer.from(input), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
}
afterEach(() => vi.unstubAllGlobals());
describe("modern authentication configuration", () => {
  it("derives the exact RP from the configured HTTPS origin, with a localhost dev exception", () => {
    expect(passkeyConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test" })).toEqual({ rpID: "desk.example.test", origin: "https://desk.example.test", secure: true });
    expect(passkeyConfig({ BYLINE_NEWSROOM_URL: "http://localhost:3010" })?.secure).toBe(false);
    expect(passkeyConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test/path" })).toBeNull();
    expect(passkeyConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_PASSKEYS_ENABLED: "0" })).toBeNull();
    expect(dbscConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test" })?.origin).toBe("https://desk.example.test");
    expect(dbscConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_DBSC_ENABLED: "0" })).toBeNull();
    expect(dbscConfig({ BYLINE_NEWSROOM_URL: "http://localhost:3010" })).toBeNull();
    expect(dbscConfig({ BYLINE_NEWSROOM_URL: "http://localhost:3010", BYLINE_DBSC_ENABLED: "1" })).toBeNull();
    expect(dbscConfig({ BYLINE_NEWSROOM_URL: "https://desk.example.test", BYLINE_DBSC_ENABLED: "1" })?.origin).toBe("https://desk.example.test");
  });
});
describe("DBSC signed proof", () => {
  it("checks ES256, the registered public key, and the signed random challenge", () => {
    const challenge = freshId();
    const registration = jwt(challenge, { typ: "dbsc+jwt", alg: "ES256", jwk });
    const result = verifyDbscProof('"' + registration + '"');
    expect(result?.challenge).toBe(challenge);
    expect(result?.publicKey).toEqual(jwk);
    const refresh = jwt(challenge, { typ: "dbsc+jwt", alg: "ES256" });
    expect(verifyDbscProof(refresh, jwk)?.challenge).toBe(challenge);
    expect(verifyDbscProof(registration, jwk)).toBeNull();
    expect(verifyDbscProof(refresh, generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "jwk" }))).toBeNull();
    expect(verifyDbscProof(refresh.slice(0, refresh.lastIndexOf(".")) + "." + Buffer.alloc(64).toString("base64url"), jwk)).toBeNull();
    expect(verifyDbscProof(jwt("bad", { typ: "dbsc+jwt", alg: "ES256", jwk }))).toBeNull();
    expect(verifyDbscProof(jwt(challenge, { typ: "JWT", alg: "ES256", jwk }))).toBeNull();
    expect(verifyDbscProof(jwt(challenge, { typ: "dbsc+jwt", alg: "none", jwk }))).toBeNull();
    expect(verifyDbscProof(jwt(challenge, { typ: "dbsc+jwt", alg: "ES256", jwk: { ...jwk, d: "private" } }))).toBeNull();
  });
});
describe("password-only Immediate UI", () => {
  it("only offers the chooser after runtime capability detection", async () => {
    vi.stubGlobal("PublicKeyCredential", { getClientCapabilities: async () => ({ immediateGet: false }) });
    vi.stubGlobal("PasswordCredential", class {});
    expect(await supportsImmediateUI()).toBe(false);
    vi.stubGlobal("PublicKeyCredential", { getClientCapabilities: async () => ({ immediateGet: true }) });
    expect(await supportsImmediateUI()).toBe(true);
  });
  it("requests a password only, not passkeys or Google, and handles an empty result", async () => {
    const get = vi.fn().mockResolvedValueOnce({ id: "staff@example.test", password: "secret", type: "password" }).mockResolvedValueOnce(null);
    vi.stubGlobal("navigator", { credentials: { get } });
    expect(await chooseSavedPassword()).toEqual({ email: "staff@example.test", password: "secret" });
    expect(get).toHaveBeenCalledWith({ password: true, uiMode: "immediate" });
    expect(await chooseSavedPassword()).toBeNull();
  });
});
