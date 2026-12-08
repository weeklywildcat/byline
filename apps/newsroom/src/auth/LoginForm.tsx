"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SubmitEvent } from "react";
import { Alert, AlertDescription } from "@byline/newsroom-ui/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@byline/newsroom-ui/ui/avatar";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Checkbox } from "@byline/newsroom-ui/ui/checkbox";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Label } from "@byline/newsroom-ui/ui/label";
import { Spinner } from "@byline/newsroom-ui/ui/spinner";
import { trackVisualViewport } from "@byline/newsroom-ui/lib/visual-viewport";
import { ChevronDown, KeyRound, Mail, ShieldCheck } from "lucide-react";
import { GoogleRedirectLink, GoogleSignInButton, type GoogleSignIn } from "./GoogleSignInButton";
import { chooseSavedPassword, navigate, postAuth, supportsImmediateUI, waitForBinding } from "./quick-sign-in";
import {
  REMEMBERED_PENDING, forgetAccount, parseRemembered, readRememberedRaw, readRememberingRaw, recordSignIn,
  setRememberingEnabled, subscribeRemembered, type RememberedAccount, type RememberedMethod,
} from "./remembered-account";

type Props = {
  google: GoogleSignIn | null;
  googleFailed: boolean;
  /** Chromebooks lead with email and password. */
  showPasswordByDefault?: boolean;
  endpoint: string;
  /** The signed-in account, read after a successful sign-in to remember it. */
  meUrl: string;
  passkeyBase?: string | null;
  dbscBase?: string | null;
  returnTo: string;
  forgotHref: string | null;
};

type Method = RememberedMethod;
type Capabilities = { immediate: boolean; passkey: boolean };

const ALL_METHODS: Method[] = ["password", "google", "passkey", "saved-password"];

// When the last method is gone, the next best way in leads: a passkey, then a
// saved password, then email and password (docs/newsroom-ux.md).
const NEXT_BEST: Method[] = ["passkey", "saved-password", "password"];

const OPTION_LABELS: Record<Method, string> = {
  password: "Use email and password",
  google: "Use your Google account",
  passkey: "Sign in with a passkey",
  "saved-password": "Use saved password",
};
const OPTION_ICONS = { password: Mail, google: null, passkey: ShieldCheck, "saved-password": KeyRound } as const;

// A touch device would raise its software keyboard the moment a field is focused.
const touchDevice = () => typeof window.matchMedia === "function" && window.matchMedia("(any-pointer: coarse)").matches;

export function LoginForm({ google, googleFailed, showPasswordByDefault = false, endpoint, meUrl, returnTo, forgotHref, passkeyBase, dbscBase }: Props) {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const rememberedRaw = useSyncExternalStore<string | null | typeof REMEMBERED_PENDING>(subscribeRemembered, readRememberedRaw, () => REMEMBERED_PENDING);
  const remembering = useSyncExternalStore(subscribeRemembered, readRememberingRaw, () => "on") === "on";
  const [selected, setSelected] = useState<Method | null>(googleFailed ? "password" : null);
  const [showOthers, setShowOthers] = useState(false);
  // The first view simply appears with the page; later switches between methods fade in.
  const [switched, setSwitched] = useState(false);
  // The method whose sign-in is in flight; it shows the spinner, and every other control waits.
  const [pending, setPending] = useState<Method | null>(null);
  const busy = pending !== null;
  const [error, setError] = useState("");
  const [googleProblem, setGoogleProblem] = useState(googleFailed);
  const [bind, setBind] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const email = useRef<HTMLInputElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;
    void supportsImmediateUI().then(immediate => {
      if (mounted) setCapabilities({ immediate, passkey: Boolean(passkeyBase) && typeof PublicKeyCredential !== "undefined" });
    });
    return () => { mounted = false; };
  }, [passkeyBase]);

  const ready = capabilities !== null && rememberedRaw !== REMEMBERED_PENDING;

  // The page is fixed; with the software keyboard open it follows the visible viewport so the fields and Sign in stay reachable.
  useEffect(() => {
    const page = root.current?.closest<HTMLElement>(".byline-login");
    return page ? trackVisualViewport(page) : undefined;
  }, [ready]);

  useEffect(() => {
    if (googleProblem && ready) alert.current?.focus();
  }, [googleProblem, ready]);

  const remembered: RememberedAccount | null = useMemo(
    () => remembering && rememberedRaw !== REMEMBERED_PENDING ? parseRemembered(rememberedRaw) : null,
    [rememberedRaw, remembering],
  );

  const available = useMemo<Record<Method, boolean>>(() => ({
    password: true,
    google: google !== null,
    passkey: Boolean(capabilities?.passkey),
    "saved-password": Boolean(capabilities?.immediate),
  }), [google, capabilities]);

  const primary: Method = useMemo(() => {
    if (remembered) return [remembered.method, ...NEXT_BEST].find(method => available[method]) ?? "password";
    return !showPasswordByDefault && available.google ? "google" : "password";
  }, [remembered, available, showPasswordByDefault]);

  // A choice the person made is kept only while it is still on offer.
  const active: Method = selected && available[selected] ? selected : primary;
  const others = ALL_METHODS.filter(method => method !== active && available[method]);

  function choose(method: Method) {
    setSwitched(true);
    setSelected(method);
    setShowOthers(false);
    setError("");
    if (method === "password" && !touchDevice()) requestAnimationFrame(() => email.current?.focus());
  }

  async function complete(method: Method) {
    // Remembering is a courtesy; nothing here can keep a signed-in person from the newsroom.
    await recordSignIn(meUrl, method);
    navigate(returnTo);
  }

  async function finish(response: Response, method: Method) {
    if (response.status === 202 && dbscBase) {
      if (!await waitForBinding(dbscBase)) {
        setBind(false);
        setError("Device-bound sign-in didn’t complete. You can sign in normally instead.");
        setShowOthers(true);
        return;
      }
    } else if (!response.ok) {
      setError(response.status >= 500 ? "Sign-in is unavailable right now. Try again shortly." :
        "Couldn’t sign in. Check your credentials, or contact a newsroom administrator for help.");
      setSelected("password");
      return;
    }
    await complete(method);
  }

  async function passwordSignIn(credentials: { email: FormDataEntryValue | null; password: FormDataEntryValue | null }, method: "password" | "saved-password") {
    await finish(await postAuth(bind && dbscBase ? dbscBase + "/login" : endpoint, credentials), method);
  }

  async function run(method: Method, action: () => Promise<void>) {
    if (busy) return;
    setPending(method);
    setError("");
    try {
      await action();
    } catch {
      setError("Couldn’t reach the newsroom. Check your connection and try again.");
    } finally { setPending(null); }
  }

  function signIn(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void run("password", () => passwordSignIn({ email: data.get("email"), password: data.get("password") }, "password"));
  }

  function savedPassword() {
    void run("saved-password", async () => {
      const saved = await chooseSavedPassword().catch(() => null);
      // Nothing to offer is not an error: the usual form is the answer.
      if (saved) await passwordSignIn(saved, "saved-password");
      else choose("password");
    });
  }

  function passkey() {
    if (!passkeyBase) return;
    void run("passkey", async () => {
      try {
        const response = await postAuth(passkeyBase + "/options");
        if (!response.ok) throw new Error("Unavailable");
        const optionsJSON = await response.json();
        const { startAuthentication } = await import("@simplewebauthn/browser");
        const credential = await startAuthentication({ optionsJSON });
        const result = await postAuth(passkeyBase + "/verify", { credential, dbsc: bind });
        if (!result.ok) throw new Error("Unavailable");
        await finish(result, "passkey");
      } catch {
        setError("Passkey sign-in didn’t complete. Try again or use another sign-in method.");
        setShowOthers(true);
      }
    });
  }

  const googleSucceeded = useCallback((destination: string) => {
    void recordSignIn(meUrl, "google").finally(() => navigate(destination));
  }, [meUrl]);
  const googleFailedToSignIn = useCallback(() => {
    setGoogleProblem(true);
    setSelected("password");
  }, []);

  if (!ready) return <div ref={root} className="byline-login-pending" aria-hidden="true" />;

  const runOption: Record<Method, () => void> = {
    password: () => choose("password"), google: () => choose("google"), passkey, "saved-password": savedPassword,
  };
  const greeting = remembered?.firstName ? `Welcome back, ${remembered.firstName}.` : "Welcome back.";
  const working = (method: Method) => pending === method ? <Spinner aria-hidden="true" /> : null;

  return <div ref={root} className="byline-login-flow">
    {remembered && <header className="byline-login-greeting">
      <Avatar className="byline-login-avatar" key={remembered.email}>
        {remembered.avatar && <AvatarImage src={remembered.avatar} alt="" />}
        <AvatarFallback aria-hidden="true">{remembered.initials}</AvatarFallback>
      </Avatar>
      <div className="byline-login-greeting-text">
        <h2>{greeting}</h2>
        {/* Which account, when the form does not already say so. */}
        {active !== "password" && <p className="byline-login-hint">{remembered.email}</p>}
      </div>
    </header>}

    {googleProblem && <Alert variant="destructive" tabIndex={-1} ref={alert}>
      <AlertDescription>Google sign-in didn’t complete. You can use your email and password below.</AlertDescription>
    </Alert>}
    {error && <Alert variant="destructive" key={error}><AlertDescription>{error}</AlertDescription></Alert>}

    <div className="byline-login-primary" key={active} data-switched={switched || undefined}>
      {active === "google" && google && <>
        {googleProblem ? <GoogleRedirectLink href={google.href} /> :
          <GoogleSignInButton google={google} onSuccess={googleSucceeded} onFailure={googleFailedToSignIn} />}
        <p className="byline-login-hint">Use your @{google.domain} account.</p>
      </>}
      {active === "passkey" && <Button type="button" size="lg" className="byline-login-action" disabled={busy} onClick={passkey}>
        {working("passkey") ?? <ShieldCheck aria-hidden="true" />}Sign in with a passkey
      </Button>}
      {active === "saved-password" && <Button type="button" size="lg" className="byline-login-action" disabled={busy} onClick={savedPassword}>
        {working("saved-password") ?? <KeyRound aria-hidden="true" />}Use saved password
      </Button>}
      {active === "password" && <form className="byline-login-form" id="byline-password-form" aria-label="Email and password" method="post" onSubmit={signIn} key={remembered?.email ?? ""}>
        <div className="byline-login-field">
          <Label htmlFor="byline-login-email">Email</Label>
          <Input id="byline-login-email" name="email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false}
            required ref={email} defaultValue={remembered?.email ?? ""} />
        </div>
        <div className="byline-login-field">
          <div className="byline-login-label-row">
            <Label htmlFor="byline-login-password">Password</Label>
            {forgotHref && <a className="byline-login-link" href={forgotHref}>Forgot password?</a>}
          </div>
          <Input id="byline-login-password" name="password" type="password" autoComplete="current-password" required />
        </div>
        <Button type="submit" size="lg" className="byline-login-action" disabled={busy}>
          {pending === "password" ? <><Spinner aria-hidden="true" />Signing in…</> : "Sign in"}
        </Button>
        {!forgotHref && <p className="byline-login-hint">Forgot your password? Ask a newsroom administrator to reset it.</p>}
      </form>}
      {dbscBase && bind && active !== "google" && <p className="byline-login-hint">Device-bound sign-in is on.</p>}
    </div>

    {(others.length > 0 || dbscBase) && <div className="byline-login-more">
      <Button type="button" variant="ghost" className="byline-login-quiet" aria-expanded={showOthers} aria-controls="byline-other-options"
        onClick={() => setShowOthers(!showOthers)}>
        Other sign-in options<ChevronDown aria-hidden="true" className="byline-login-chevron" />
      </Button>
      {/* Collapsed, the list is inert: out of the tab order and the accessibility tree, and 0px tall. */}
      <div id="byline-other-options" className="byline-login-options" data-open={showOthers || undefined} inert={!showOthers}>
        <div className="byline-login-options-clip">
          <div className="byline-login-options-list">
            {others.map(method => {
              // After Google's own button fails, its redirect flow is the way back to Google.
              if (method === "google" && google && googleProblem) {
                return <GoogleRedirectLink key={method} href={google.href} />;
              }
              const Icon = OPTION_ICONS[method];
              return <Button key={method} type="button" variant="outline" size="lg" className="byline-login-action" disabled={busy} onClick={runOption[method]}>
                {working(method) ?? (Icon && <Icon aria-hidden="true" />)}{OPTION_LABELS[method]}
              </Button>;
            })}
            {dbscBase && <details className="byline-login-advanced">
              <summary>Advanced<ChevronDown aria-hidden="true" className="byline-login-chevron" /></summary>
              <label className="byline-login-check">
                <Checkbox checked={bind} onCheckedChange={setBind} disabled={busy} />
                <span>Use device-bound sign-in (experimental)<span className="byline-login-hint">Requires a supported Chrome browser. Stay signed in for up to 7 days on your own device. Do not use on shared devices.</span></span>
              </label>
            </details>}
          </div>
        </div>
      </div>
    </div>}

    {remembered ?
      <Button type="button" variant="link" className="byline-login-quiet byline-login-forget" onClick={() => { forgetAccount(); setSelected(null); setError(""); }}>Not you?</Button> :
      <label className="byline-login-check byline-login-remember">
        <Checkbox checked={remembering} onCheckedChange={setRememberingEnabled} />
        <span>Remember me on this browser</span>
      </label>}
  </div>;
}
