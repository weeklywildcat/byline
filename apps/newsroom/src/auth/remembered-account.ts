/**
 * The browser-local "welcome back" preference for the sign-in page.
 *
 * It is a presentation hint and nothing else: a first name, initials, an email
 * address to prefill, the method that last worked, and an optional small portrait.
 * It never holds a
 * password, token, session, credential, key, role or any proof of identity, and
 * nothing may treat it as one. Every value read back is untrusted input, so it
 * is validated and bounded; storage that is missing, blocked or corrupted
 * simply means there is no remembered account.
 */
import { firstName, initials } from "../ui/person-name";
import { fetchRememberedPortrait, MAX_REMEMBERED_PORTRAIT_LENGTH, parseRememberedPortrait } from "./remembered-portrait";

export const REMEMBERED_KEY = "byline:remembered-account:v1";
export const REMEMBER_PREFERENCE_KEY = "byline:remember-account:v1";
/** Changes every time an account is forgotten, so a sign-in that was already in flight cannot bring it back. */
export const FORGOTTEN_KEY = "byline:remembered-account-forgotten:v1";
const PREFERENCE_OFF = "off";
const CHANGE_EVENT = "byline:remembered-account-changed";

export const REMEMBERED_METHODS = ["password", "saved-password", "passkey", "google"] as const;
export type RememberedMethod = (typeof REMEMBERED_METHODS)[number];

export type RememberedAccount = {
  version: 1;
  firstName: string | null;
  initials: string;
  /** Optional, bounded local thumbnail; never a remote URL. */
  avatar?: string;
  email: string;
  method: RememberedMethod;
  /** Epoch milliseconds of the successful sign-in. */
  at: number;
};

/** A remembered account is forgotten this long after the sign-in that created it. */
export const REMEMBERED_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}$/;

/** What `useSyncExternalStore` sees before the browser's storage has been read. */
export const REMEMBERED_PENDING = Symbol("remembered-account-pending");

const isMethod = (value: unknown): value is RememberedMethod =>
  typeof value === "string" && (REMEMBERED_METHODS as readonly string[]).includes(value);

/** Validate one stored string. Anything unexpected, stale or oversized is `null`. */
export function parseRemembered(raw: string | null, now = Date.now()): RememberedAccount | null {
  if (!raw || raw.length > 2048 + MAX_REMEMBERED_PORTRAIT_LENGTH) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const record = value as Record<string, unknown>;
    const { email, at } = record;
    if (record.version !== 1 || !isMethod(record.method)) return null;
    if (typeof email !== "string" || email.length > 320 || !EMAIL.test(email)) return null;
    if (typeof at !== "number" || !Number.isFinite(at) || at > now + CLOCK_SKEW_MS || now - at > REMEMBERED_MAX_AGE_MS) return null;
    const first = record.firstName;
    if (first !== null && (typeof first !== "string" || firstName(first) !== first)) return null;
    const letters = record.initials;
    if (typeof letters !== "string" || !letters || Array.from(letters).length > 2) return null;
    const avatar = parseRememberedPortrait(record.avatar);
    // Retain the original size bound for the non-image fields.
    if (raw.length - (typeof record.avatar === "string" ? record.avatar.length : 0) > 2048) return null;
    return { version: 1, firstName: first, initials: letters, email, method: record.method, at, ...(avatar ? { avatar } : {}) };
  } catch {
    return null;
  }
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // Managed browsers can block storage outright; sign-in never depends on it.
    return null;
  }
}

/** The raw string, for `useSyncExternalStore` (a primitive, so snapshots stay stable). */
export function readRememberedRaw(): string | null {
  try {
    return storage()?.getItem(REMEMBERED_KEY) ?? null;
  } catch {
    return null;
  }
}

export const readRemembered = (now = Date.now()) => parseRemembered(readRememberedRaw(), now);

// A browser that cannot store the preference still honors it for this visit.
// Where it was stored, the stored value wins, so every tab follows the latest choice.
let unsavedPreference: boolean | null = null;

export function rememberingEnabled(): boolean {
  if (unsavedPreference !== null) return unsavedPreference;
  try {
    return storage()?.getItem(REMEMBER_PREFERENCE_KEY) !== PREFERENCE_OFF;
  } catch {
    return true;
  }
}

/** The raw preference, for `useSyncExternalStore`. */
export const readRememberingRaw = () => (rememberingEnabled() ? "on" : PREFERENCE_OFF);

function announce() {
  try { window.dispatchEvent(new Event(CHANGE_EVENT)); } catch { /* nothing to tell */ }
}

/** Turning remembering off also forgets whoever is remembered. */
export function setRememberingEnabled(enabled: boolean): void {
  let saved = false;
  try {
    const store = storage();
    if (store) {
      if (enabled) store.removeItem(REMEMBER_PREFERENCE_KEY);
      else store.setItem(REMEMBER_PREFERENCE_KEY, PREFERENCE_OFF);
      saved = true;
    }
  } catch { /* the in-memory choice applies instead */ }
  unsavedPreference = saved ? null : enabled;
  if (!enabled) forgetAccount();
  else announce();
}

function forgetMark(): string | null {
  try {
    return storage()?.getItem(FORGOTTEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function forgetAccount(): void {
  try {
    const store = storage();
    store?.removeItem(REMEMBERED_KEY);
    store?.setItem(FORGOTTEN_KEY, `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  } catch { /* nothing stored that we can reach */ }
  announce();
}

export type RememberingMark = { readonly forgotten: string | null };

/** Take before waiting on the account to remember; see `rememberAccount`. */
export const beginRemembering = (): RememberingMark => ({ forgotten: forgetMark() });

/**
 * Remember an account the server has just authenticated. `user` must come from
 * the signed-in session (`/users/me`), never from what was typed or from an
 * unverified identity. A caller that waited for `user` passes `since`, the
 * `beginRemembering()` mark from before it asked: if any tab forgot the account
 * in between, nothing is stored. Returns whether anything was stored.
 */
export function rememberAccount(user: Record<string, unknown>, method: RememberedMethod, now = Date.now(), since?: RememberingMark, portrait?: string): boolean {
  if (!rememberingEnabled()) return false;
  if (since !== undefined && forgetMark() !== since.forgotten) return false;
  const email = typeof user.email === "string" ? user.email.trim() : "";
  if (!EMAIL.test(email) || email.length > 320) return false;
  const name = typeof user.name === "string" ? user.name : "";
  const avatar = parseRememberedPortrait(portrait);
  const record: RememberedAccount = {
    version: 1,
    firstName: firstName(name),
    initials: Array.from(initials(name || email)).slice(0, 2).join(""),
    email,
    method,
    at: now,
    ...(avatar ? { avatar } : {}),
  };
  try {
    const store = storage();
    if (!store) return false;
    try {
      store.setItem(REMEMBERED_KEY, JSON.stringify(record));
    } catch (error) {
      // The text-only greeting can still fit if the browser is short on storage.
      if (!record.avatar) throw error;
      delete record.avatar;
      store.setItem(REMEMBERED_KEY, JSON.stringify(record));
    }
  } catch {
    return false;
  }
  announce();
  return true;
}

/** Re-render on this tab's changes and on other tabs' (`storage` events). */
export function subscribeRemembered(onChange: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === REMEMBERED_KEY || event.key === REMEMBER_PREFERENCE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

/**
 * After a successful sign-in, record the account the session actually belongs
 * to. Never throws and never delays navigation for long: a failure here only
 * means the account is not remembered this time.
 */
export async function recordSignIn(meUrl: string, method: RememberedMethod): Promise<void> {
  if (!rememberingEnabled()) return;
  const since = beginRemembering();
  try {
    const signal = AbortSignal.timeout(3000);
    const response = await fetch(meUrl, { credentials: "same-origin", cache: "no-store", signal });
    if (!response.ok) return;
    const { user } = await response.json();
    if (user && typeof user === "object") {
      const portrait = await fetchRememberedPortrait(meUrl, user, signal);
      rememberAccount(user, method, Date.now(), since, portrait);
    }
  } catch { /* sign-in already succeeded; remembering is optional */ }
}

/** Set by the server (never by a URL) when a redirect-based sign-in succeeds, so the next page can record it. */
export const SIGN_IN_HANDOFF_COOKIE = "byline-signed-in";
const HANDOFF = new RegExp(`(?:^|;\\s*)(?:__Host-)?${SIGN_IN_HANDOFF_COOKIE}=(google)(?:;|$)`);

/** Read and clear the handoff cookie. It carries only the method, never an identity. */
export function takeSignInHandoff(): RememberedMethod | null {
  try {
    const method = HANDOFF.exec(document.cookie)?.[1];
    if (!method) return null;
    const secure = location.protocol === "https:";
    document.cookie = `${secure ? "__Host-" : ""}${SIGN_IN_HANDOFF_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax${secure ? "; Secure" : ""}`;
    return isMethod(method) ? method : null;
  } catch {
    return null;
  }
}
