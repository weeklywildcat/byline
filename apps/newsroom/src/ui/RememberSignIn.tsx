"use client";

import { useConfig } from "@payloadcms/ui";
import { useEffect } from "react";
import { recordSignIn, takeSignInHandoff } from "../auth/remembered-account";

/**
 * Finishes a redirect-based sign-in: when the server has just signed this
 * browser in, remember the account the session belongs to for the next visit's
 * sign-in page. Renders nothing and does nothing on any other page load.
 */
export function RememberSignIn() {
  const { config } = useConfig();
  const meUrl = `${config.routes.api}/users/me`;
  useEffect(() => {
    const method = takeSignInHandoff();
    if (method) void recordSignIn(meUrl, method);
  }, [meUrl]);
  return null;
}
