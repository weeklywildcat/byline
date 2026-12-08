type CredentialCapabilities = { immediateGet?: boolean };

export async function supportsImmediateUI(): Promise<boolean> {
  try {
    const key = globalThis.PublicKeyCredential as typeof PublicKeyCredential & {
      getClientCapabilities?: () => Promise<CredentialCapabilities>;
    };
    return Boolean("PasswordCredential" in globalThis && (await key?.getClientCapabilities?.())?.immediateGet);
  } catch { return false; }
}

/** Password-only on purpose. This never invokes WebAuthn or Google sign-in,
 * so it is useful on ChromeOS if managed password saving is permitted. */
export async function chooseSavedPassword(): Promise<{ email: string; password: string } | null> {
  const credential = await navigator.credentials.get({ password: true, uiMode: "immediate" } as CredentialRequestOptions);
  if (credential?.type !== "password") return null;
  const saved = credential as Credential & { password?: string };
  return saved.id && typeof saved.password === "string" ? { email: saved.id, password: saved.password } : null;
}

/** The one place sign-in leaves the page, so it can be observed in tests. */
export const navigate = (url: string) => window.location.assign(url);

export async function postAuth(url: string, data?: unknown) {
  return fetch(url, { method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify(data ?? {}) });
}

/** Explicit experimental sign-in waits for Chrome to finish registration.
 * Never report success while only a pending grant exists. */
export async function waitForBinding(base: string): Promise<boolean> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await postAuth(base + "/status");
    if (response.ok && (await response.json()).bound === true) return true;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  await postAuth(base + "/cancel").catch(() => undefined);
  return false;
}
