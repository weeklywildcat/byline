"use client";

import { useSyncExternalStore } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@byline/newsroom-ui/ui/alert-dialog";
import { forgetAccount, readRemembered } from "../../auth/remembered-account";
import { useShellNavigation } from "./navigation";
import { forgetDevice, unsubscribeBrowser } from "./push";

/**
 * Signing out is one action. When this device remembers the account for the
 * sign-in page's "welcome back", the shell asks whether to keep it; with
 * nothing remembered it signs out at once. The question lives in one store
 * and one prompt (`SignOutPrompt`, mounted once by the shell), so it survives
 * the menu or sheet that asked closing first.
 */
type Target = { logoutUrl: string; loginHref: string };
/** Longest sign-out waits for the newsroom to forget this device. */
const PUSH_WAIT_MS = 2000;
type State = { asking: Target | null; signingOut: boolean };

let state: State = { asking: null, signingOut: false };
const listeners = new Set<() => void>();
function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
const read = () => state;

async function endSession(target: Target, forget: boolean) {
  set({ asking: null, signingOut: true });
  // Forgetting happens first, so on a shared device it holds even if the request fails.
  if (forget) forgetAccount();
  try {
    // A signed-out browser stops getting this account's notifications (the logout URL is under the API route).
    const api = target.logoutUrl.replace(/\/users\/logout.*$/, "");
    const endpoint = await unsubscribeBrowser().catch(() => null);
    // Only the server's tidying is timed: a device it still lists is dropped at the next send.
    if (endpoint) await Promise.race([forgetDevice(api, endpoint).catch(() => null), new Promise((resolve) => window.setTimeout(resolve, PUSH_WAIT_MS))]);
    await fetch(target.logoutUrl, { method: "POST", credentials: "include" });
  } finally {
    window.location.assign(target.loginHref);
  }
}

export function useSignOut(logoutUrl: string, loginHref: string) {
  const { signingOut } = useSyncExternalStore(subscribe, read, read);
  const { runGuarded } = useShellNavigation();
  return {
    signingOut,
    signOut: () => runGuarded(() => {
      const target = { logoutUrl, loginHref };
      if (readRemembered()) set({ asking: target });
      else void endSession(target, false);
    }),
  };
}

/** The one "keep this account saved?" question, mounted once by the shell. */
export function SignOutPrompt() {
  const { asking, signingOut } = useSyncExternalStore(subscribe, read, read);
  return (
    <AlertDialog open={asking !== null} onOpenChange={(open) => { if (!open && !signingOut) set({ asking: null }); }}>
      {/* Three answers need a little more than the default width. */}
      <AlertDialogContent className="data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>Keep your account saved on this device?</AlertDialogTitle>
          <AlertDialogDescription>Next time, Byline will welcome you back and fill in your email. On a shared or school computer, forget it.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="outline" disabled={signingOut} onClick={() => asking && void endSession(asking, true)}>Forget and sign out</AlertDialogAction>
          <AlertDialogAction autoFocus disabled={signingOut} onClick={() => asking && void endSession(asking, false)}>Keep and sign out</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
