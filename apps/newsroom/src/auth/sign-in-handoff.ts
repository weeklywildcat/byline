import { generateCookie } from "payload/shared";
import { SIGN_IN_HANDOFF_COOKIE } from "./remembered-account";

/**
 * A redirect-based sign-in leaves the browser on a newsroom page with no
 * script of ours having run, so the page that follows has to record "welcome
 * back". The server asks it to with a two-minute cookie that is set only after
 * the session exists. It names the method and nothing else (no name, email or
 * session), and the page still reads the account from the signed-in session.
 * Scripts can read it by design; it grants nothing.
 */
export function signInHandoffCookie(secure: boolean, method: "google") {
  return generateCookie<false>({
    name: `${secure ? "__Host-" : ""}${SIGN_IN_HANDOFF_COOKIE}`, value: method, secure, httpOnly: false, sameSite: "Lax",
    path: "/", expires: new Date(Date.now() + 120_000), returnCookieAsObject: false,
  });
}
