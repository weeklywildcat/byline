import { validatedNewsroomOrigin } from "./config";

export const PASSKEY = "/byline/auth/passkeys";
export const DBSC = "/byline/auth/dbsc";

export function passkeyConfig(env: Record<string, string | undefined> = process.env) {
  const origin = validatedNewsroomOrigin(env);
  return origin && env.BYLINE_PASSKEYS_ENABLED !== "0" ? { origin: origin.origin, rpID: origin.hostname, secure: origin.protocol === "https:" } : null;
}

/** Available on HTTPS by default; actual device binding is still an explicit
 * sign-in choice, not a claim that a browser supports DBSC. */
export function dbscConfig(env: Record<string, string | undefined> = process.env) {
  const origin = validatedNewsroomOrigin(env);
  return env.BYLINE_DBSC_ENABLED !== "0" && origin?.protocol === "https:" ? origin : null;
}
