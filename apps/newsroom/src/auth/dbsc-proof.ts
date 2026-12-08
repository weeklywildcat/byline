import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { isRandomId } from "./modern-session";

// The DBSC working draft uses a structured-field string; Chrome's deployed
// protocol has also emitted a bare JWT. Accept only an unambiguous token.
export function headerToken(value: string | null, pattern: RegExp) {
  if (!value || value.length > 8192) return null;
  const token = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
  return pattern.test(token) ? token : null;
}
const jwtPattern = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Validate the signed, single-use challenge using the registered key. Only
 * ES256 is advertised in this pilot. No client-selected algorithm, URL, key
 * reference, or private key material is accepted. */
export function verifyDbscProof(header: string | null, registered?: JsonWebKey) {
  const token = headerToken(header, jwtPattern);
  if (!token) return null;
  try {
    const [protectedHeader, payload, signature] = token.split(".");
    const metadata = JSON.parse(Buffer.from(protectedHeader, "base64url").toString("utf8"));
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (metadata.typ !== "dbsc+jwt" || metadata.alg !== "ES256" || metadata.crit || !isRandomId(claims.jti)) return null;
    if (registered && metadata.jwk !== undefined) return null;
    const jwk = registered ?? metadata.jwk;
    if (!jwk || jwk.kty !== "EC" || jwk.crv !== "P-256" || !isRandomId(jwk.x) || !isRandomId(jwk.y) || jwk.d !== undefined) return null;
    const key: JsonWebKey = { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y };
    const bytes = Buffer.from(signature, "base64url");
    if (bytes.length !== 64 || !verify("sha256", Buffer.from(`${protectedHeader}.${payload}`),
      { key: createPublicKey({ key, format: "jwk" }), dsaEncoding: "ieee-p1363" }, bytes)) return null;
    return { challenge: claims.jti as string, publicKey: key };
  } catch { return null; }
}
