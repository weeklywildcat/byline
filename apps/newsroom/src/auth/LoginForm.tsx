"use client";

import { useCallback, useEffect, useRef, useState, type SubmitEvent } from "react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { trackVisualViewport } from "@byline/newsroom-ui/lib/visual-viewport";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { KeyRound, ShieldCheck } from "lucide-react";
import { chooseSavedPassword, postAuth, supportsImmediateUI, waitForBinding } from "./quick-sign-in";
import { GoogleRedirectLink, GoogleSignInButton, type GoogleSignIn } from "./GoogleSignInButton";

type Props = {
  google: GoogleSignIn | null;
  googleFailed: boolean;
  showPasswordByDefault?: boolean;
  endpoint: string;
  passkeyBase?: string | null;
  dbscBase?: string | null;
  returnTo: string;
  forgotHref: string | null;
};

export function LoginForm({ google, googleFailed, showPasswordByDefault = false, endpoint, returnTo, forgotHref, passkeyBase, dbscBase }: Props) {
  const [expanded, setExpanded] = useState(!google || googleFailed || showPasswordByDefault);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [buttonFailed, setButtonFailed] = useState(false);
  const [immediate, setImmediate] = useState(false);
  const [passkey, setPasskey] = useState(false);
  const [bind, setBind] = useState(false);
  useEffect(() => {
    let mounted = true;
    void supportsImmediateUI().then(supported => { if (mounted) setImmediate(supported); });
    if (passkeyBase && typeof PublicKeyCredential !== "undefined") setPasskey(true);
    return () => { mounted = false; };
  }, [passkeyBase]);
  const email = useRef<HTMLInputElement>(null);
  const googleError = useRef<HTMLParagraphElement>(null);

  // The page is fixed; with the software keyboard open it follows the visible viewport so the fields and Sign in stay reachable.
  useEffect(() => {
    const page = email.current?.closest<HTMLElement>(".byline-login");
    return page ? trackVisualViewport(page) : undefined;
  }, []);

  useEffect(() => {
    if (googleFailed || buttonFailed) googleError.current?.focus();
  }, [googleFailed, buttonFailed]);

  const onGoogleFailure = useCallback(() => {
    setButtonFailed(true);
    setExpanded(true);
  }, []);

  async function finish(response: Response) {
    if (response.status === 202 && dbscBase) {
      if (!await waitForBinding(dbscBase)) {
        setBind(false);
        setError("Device-bound sign-in didn’t complete. You can sign in normally instead.");
        setExpanded(true);
        return;
      }
    } else if (!response.ok) {
      setError(response.status >= 500 ? "Sign-in is unavailable right now. Try again shortly." :
        "Couldn’t sign in. Check your credentials, or contact a newsroom administrator for help.");
      setExpanded(true);
      return;
    }
    window.location.assign(returnTo);
  }

  async function passwordSignIn(credentials: { email: FormDataEntryValue | null; password: FormDataEntryValue | null }) {
    await finish(await postAuth(bind && dbscBase ? dbscBase + "/login" : endpoint, credentials));
  }

  async function signIn(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await passwordSignIn({ email: data.get("email"), password: data.get("password") });
    } catch {
      setError("Couldn’t reach the newsroom. Check your connection and try again.");
    } finally { setBusy(false); }
  }

  async function quickSignIn() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const saved = await chooseSavedPassword().catch(() => null);
      if (saved) { await passwordSignIn(saved); return; }
      setExpanded(true);
      requestAnimationFrame(() => email.current?.focus());
    } catch {
      setError("Couldn’t reach the newsroom. Check your connection and try again.");
      setExpanded(true);
    } finally { setBusy(false); }
  }

  async function signInWithPasskey() {
    if (!passkeyBase || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await postAuth(passkeyBase + "/options");
      if (!response.ok) throw new Error("Unavailable");
      const optionsJSON = await response.json();
      const { startAuthentication } = await import("@simplewebauthn/browser");
      const credential = await startAuthentication({ optionsJSON });
      const result = await postAuth(passkeyBase + "/verify", { credential, dbsc: bind });
      if (!result.ok) throw new Error("Unavailable");
      await finish(result);
    } catch {
      setError("Passkey sign-in didn’t complete. Try again or use your email and password.");
      setExpanded(true);
    } finally { setBusy(false); }
  }

  return <>
    {(googleFailed || buttonFailed) && <p className="byline-login-error" role="alert" tabIndex={-1} ref={googleError}>
      Google sign-in didn’t complete. You can use your email and password below.
    </p>}
    {google && <div className="byline-login-options">
      {googleFailed || buttonFailed ? <GoogleRedirectLink href={google.href} /> :
        <GoogleSignInButton google={google} onFailure={onGoogleFailure} />}
      <p>Use your @{google.domain} account.</p>
      <button type="button" className="byline-login-toggle" aria-controls="byline-password-form" aria-expanded={expanded}
        onClick={() => {
          setExpanded(!expanded);
          if (!expanded) requestAnimationFrame(() => email.current?.focus());
        }}>
        {showPasswordByDefault && expanded ? "Hide email and password" : "Use email and password"}
      </button>
    </div>}
    {(immediate || passkey || dbscBase) && <div className="mb-3 mt-3 grid gap-2">
      {immediate && <Button type="button" size="lg" variant="outline" disabled={busy} onClick={quickSignIn}><KeyRound aria-hidden="true" />Use saved password</Button>}
      {passkey && <Button type="button" size="lg" variant="outline" disabled={busy} onClick={signInWithPasskey}><ShieldCheck aria-hidden="true" />Sign in with a passkey</Button>}
      {dbscBase && <label className="flex items-start gap-2 text-sm">
        <Checkbox checked={bind} onCheckedChange={setBind} disabled={busy} />
        <span>Use device-bound sign-in (experimental)<span className="block text-xs text-muted-foreground">Requires a supported Chrome browser. {showPasswordByDefault ? "Uses the ordinary session length." : "Stay signed in for up to 7 days on your own device."} Do not use on shared devices.</span></span>
      </label>}
    </div>}
    <form className="byline-login-form" id="byline-password-form" aria-label="Email and password"
      hidden={!expanded} method="post" onSubmit={signIn}>
      <label htmlFor="byline-login-email">Email</label>
      <Input id="byline-login-email" name="email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required ref={email} />
      <label htmlFor="byline-login-password">Password</label>
      <Input id="byline-login-password" name="password" type="password" autoComplete="current-password" required />
      <p className="byline-login-error" role="alert">{error}</p>
      <Button type="submit" variant={google ? "outline" : "default"} size="lg" disabled={busy}>
        {busy ? "Signing in…" : "Sign in"}
      </Button>
      {forgotHref ? <a className="byline-login-reset" href={forgotHref}>Forgot password?</a> :
        <p className="byline-login-reset">Forgot your password? Ask a newsroom administrator to reset it.</p>}
    </form>
  </>;
}
