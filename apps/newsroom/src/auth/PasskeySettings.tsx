"use client";

import { useCallback, useEffect, useState } from "react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Input } from "@byline/newsroom-ui/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@byline/newsroom-ui/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { KeyRound } from "lucide-react";
import { postAuth } from "./quick-sign-in";

type Key = { id: string; name: string; createdAt: string; lastUsedAt: string | null };
type State = { keys: Key[]; canEnroll: boolean };

export function PasskeySettings({ base, chromebook }: { base: string | null; chromebook: boolean }) {
  const [state, setState] = useState<State>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [remove, setRemove] = useState<Key | null>(null);
  const [supported, setSupported] = useState(false);
  const load = useCallback(async () => {
    if (!base) return;
    const response = await postAuth(base + "/list");
    if (!response.ok) throw new Error("Unavailable");
    setState(await response.json());
  }, [base]);
  useEffect(() => {
    setSupported(typeof PublicKeyCredential !== "undefined");
    void load().catch(() => setError("Couldn’t load your passkeys."));
  }, [load]);

  async function register() {
    if (!base || busy || !name.trim()) return;
    setBusy(true); setError("");
    try {
      const response = await postAuth(base + "/register/options");
      if (!response.ok) throw new Error("Unavailable");
      const optionsJSON = await response.json();
      const { startRegistration } = await import("@simplewebauthn/browser");
      const credential = await startRegistration({ optionsJSON });
      const result = await postAuth(base + "/register/verify", { credential, name });
      if (!result.ok) throw new Error("Unavailable");
      setName("");
      await load();
    } catch { setError("Couldn’t add the passkey. Sign in again if your session is no longer recent, then retry."); }
    finally { setBusy(false); }
  }

  async function revoke(key: Key) {
    if (!base || busy) return;
    setBusy(true); setError(""); setRemove(null);
    try {
      const response = await postAuth(base + "/remove", { id: key.id });
      if (!response.ok) throw new Error("Unavailable");
      await load();
    } catch { setError("Couldn’t remove the passkey. Try again."); }
    finally { setBusy(false); }
  }

  return <Card>
    <CardHeader>
      <CardTitle className="flex items-center gap-2"><KeyRound aria-hidden="true" className="size-4" />Passkeys</CardTitle>
      <CardDescription>Use your personal device’s screen lock, biometric authentication or password manager to sign in. Never register a passkey on a school-managed or shared device.</CardDescription>
    </CardHeader>
    <CardContent className="grid gap-4">
      {!base ? <p className="text-sm text-muted-foreground">{chromebook ? "Passkeys are unavailable on Chromebooks. Use a personal phone, tablet or computer to add or manage them." : "Passkeys are not configured for this newsroom."}</p> : <>
        {!state && !error && <p role="status" className="text-sm text-muted-foreground">Loading passkeys…</p>}
        {state && (state.keys.length ? <ul className="grid gap-3">
          {state.keys.map(key => <li key={key.id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3">
            <div className="grid gap-1"><span className="font-medium">{key.name}</span><span className="text-xs text-muted-foreground">Added {key.createdAt.slice(0, 10)} · {key.lastUsedAt ? "Last used " + key.lastUsedAt.slice(0, 10) : "Not used yet"}</span></div>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setRemove(key)}>Remove</Button>
          </li>)}
        </ul> : <p className="text-sm text-muted-foreground">No passkeys registered.</p>)}
        {state && !state.canEnroll ? <p className="text-sm text-muted-foreground">For your security, sign out and sign in again before adding a passkey (within five minutes of signing in).</p> :
          state && supported ? <div className="grid gap-2">
            <label htmlFor="byline-passkey-name" className="text-sm font-medium">Passkey name</label>
            <Input id="byline-passkey-name" value={name} onChange={event => setName(event.target.value)} placeholder="e.g. My iPhone" maxLength={80} disabled={busy} />
            <Button type="button" disabled={busy || !name.trim() || state.keys.length >= 10} onClick={register}>{busy ? "Working…" : "Add passkey"}</Button>
          </div> : state && <p className="text-sm text-muted-foreground">This browser does not support passkeys.</p>}
      </>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <AlertDialog open={Boolean(remove)} onOpenChange={open => { if (!open) setRemove(null); }}>
        <AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Remove this passkey?</AlertDialogTitle>
          <AlertDialogDescription>{remove?.name} will no longer be able to sign in to Byline. Existing sessions are not signed out.</AlertDialogDescription>
        </AlertDialogHeader><AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => { if (remove) void revoke(remove); }}>Remove passkey</AlertDialogAction>
        </AlertDialogFooter></AlertDialogContent>
      </AlertDialog>
    </CardContent>
  </Card>;
}
