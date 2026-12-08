"use client";

import { useState } from "react";
import { forgetAccount } from "../../auth/remembered-account";
import { useShellNavigation } from "./navigation";

export function useSignOut(logoutUrl: string, loginHref: string) {
  const [signingOut, setSigningOut] = useState(false);
  const { runGuarded } = useShellNavigation();

  async function endSession(forget: boolean) {
    setSigningOut(true);
    // Signing out normally keeps "welcome back" for the next visit. On a shared
    // device, forgetting happens first, so it holds even if the request fails.
    if (forget) forgetAccount();
    try {
      await fetch(logoutUrl, { method: "POST", credentials: "include" });
    } finally {
      window.location.assign(loginHref);
    }
  }

  return {
    signingOut,
    signOut: () => runGuarded(() => void endSession(false)),
    signOutAndForget: () => runGuarded(() => void endSession(true)),
  };
}
