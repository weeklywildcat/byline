// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REMEMBERED_KEY, REMEMBERED_MAX_AGE_MS, REMEMBER_PREFERENCE_KEY, forgetAccount, parseRemembered, readRemembered,
  recordSignIn, rememberAccount, rememberingEnabled, setRememberingEnabled, takeSignInHandoff,
} from "../src/auth/remembered-account";
import { signInHandoffCookie } from "../src/auth/sign-in-handoff";
import { firstName, initials } from "../src/ui/person-name";

const NOW = Date.UTC(2026, 11, 7);
const AVATAR = "data:image/webp;base64,AAAA";
const record = (extra: Record<string, unknown> = {}) => JSON.stringify({
  version: 1, firstName: "Gibson", initials: "GB", email: "gibson@weeklywildcat.com", method: "passkey", at: NOW - 1000, ...extra,
});

beforeEach(() => {
  window.localStorage.clear();
  setRememberingEnabled(true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("shared name helpers", () => {
  it("greets by first name and abbreviates by first and last initial", () => {
    expect(firstName("Gibson Bell")).toBe("Gibson");
    expect(firstName("gibson@weeklywildcat.com")).toBeNull();
    expect(firstName("  ")).toBeNull();
    expect(initials("Gibson Bell")).toBe("GB");
    expect(initials("Mary Jane Smith")).toBe("MS");
    expect(initials("Cher")).toBe("C");
    expect(initials(" ")).toBe("?");
  });
});

describe("remembered account validation", () => {
  it("accepts a well-formed, current record", () => {
    expect(parseRemembered(record(), NOW)).toEqual({
      version: 1, firstName: "Gibson", initials: "GB", email: "gibson@weeklywildcat.com", method: "passkey", at: NOW - 1000,
    });
    expect(parseRemembered(record({ firstName: null }), NOW)?.firstName).toBeNull();
  });

  it.each(["password", "saved-password", "passkey", "google"])("knows the %s method", method => {
    expect(parseRemembered(record({ method }), NOW)?.method).toBe(method);
  });

  it("ignores corrupted, oversized, outdated and tampered records", () => {
    for (const raw of [
      null, "", "not json", "[]", "null", "42", `"x"`, "x".repeat(3000),
      record({ version: 2 }), record({ version: undefined }), record({ method: "dbsc" }), record({ method: "sms" }),
      record({ email: "not an email" }), record({ email: `${"a".repeat(400)}@x.test` }), record({ email: 5 }),
      record({ at: "yesterday" }), record({ at: NOW + 10 * 24 * 60 * 60 * 1000 }), record({ at: NOW - REMEMBERED_MAX_AGE_MS - 1 }),
      record({ firstName: "Gibson Bell" }), record({ firstName: "<script>" }), record({ firstName: 3 }),
      record({ initials: "" }), record({ initials: "ABC" }), record({ initials: 4 }),
    ]) expect(parseRemembered(raw, NOW), String(raw).slice(0, 40)).toBeNull();
  });

  it("accepts a bounded raster thumbnail, not arbitrary image URLs or markup", () => {
    expect(parseRemembered(record({ avatar: AVATAR }), NOW)?.avatar).toBe(AVATAR);
    for (const avatar of ["https://example.test/avatar.png", "/api/media/file/portrait.webp", "data:image/svg+xml;base64,AAAA",
      "data:image/png;base64,<script>", "data:image/webp;base64," + "A".repeat(64 * 1024), 4]) {
      expect(parseRemembered(record({ avatar }), NOW)).toEqual(parseRemembered(record(), NOW));
    }
  });

  it("expires after ninety days", () => {
    expect(parseRemembered(record({ at: NOW - REMEMBERED_MAX_AGE_MS + 1000 }), NOW)).not.toBeNull();
    expect(parseRemembered(record({ at: NOW - REMEMBERED_MAX_AGE_MS - 1000 }), NOW)).toBeNull();
  });
});

describe("remembering an account", () => {
  it("stores only presentation fields, from the authenticated user", () => {
    expect(rememberAccount({ name: "Gibson Bell", email: "gibson@weeklywildcat.com", role: "administrator", password: "x", token: "y" }, "google", NOW)).toBe(true);
    const stored = JSON.parse(window.localStorage.getItem(REMEMBERED_KEY)!);
    expect(stored).toEqual({ version: 1, firstName: "Gibson", initials: "GB", email: "gibson@weeklywildcat.com", method: "google", at: NOW });
    expect(readRemembered(NOW)?.firstName).toBe("Gibson");
  });

  it("keeps the portrait only with its account and drops it when forgetting or disabling remembering", () => {
    const user = { name: "Gibson", email: "gibson@weeklywildcat.com" };
    rememberAccount(user, "password", NOW, undefined, AVATAR);
    expect(readRemembered(NOW)?.avatar).toBe(AVATAR);
    rememberAccount({ name: "Other", email: "other@weeklywildcat.com" }, "google", NOW);
    expect(readRemembered(NOW)?.avatar).toBeUndefined();
    rememberAccount(user, "password", NOW, undefined, AVATAR);
    forgetAccount();
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
    rememberAccount(user, "password", NOW, undefined, AVATAR);
    setRememberingEnabled(false);
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
  });

  it("falls back to initials if the browser has no room for the thumbnail", () => {
    const set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function(this: Storage, key, value) {
      if (value.includes(AVATAR)) throw new DOMException("full", "QuotaExceededError");
      set.call(this, key, value);
    });
    expect(rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password", NOW, undefined, AVATAR)).toBe(true);
    expect(readRemembered(NOW)).toMatchObject({ firstName: "Gibson", initials: "G" });
    expect(readRemembered(NOW)?.avatar).toBeUndefined();
  });

  it("falls back to the email when an account has no usable name", () => {
    rememberAccount({ name: "", email: "gibson@weeklywildcat.com" }, "password", NOW);
    expect(readRemembered(NOW)).toMatchObject({ firstName: null, initials: "G" });
  });

  it("does not store an unusable identity or when remembering is off", () => {
    expect(rememberAccount({ name: "Gibson", email: "nope" }, "password")).toBe(false);
    expect(rememberAccount({}, "password")).toBe(false);
    setRememberingEnabled(false);
    expect(window.localStorage.getItem(REMEMBER_PREFERENCE_KEY)).toBe("off");
    expect(rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password")).toBe(false);
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
  });

  it("turning remembering off forgets who was remembered, and turning it on restores the default", () => {
    rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password");
    setRememberingEnabled(false);
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
    expect(rememberingEnabled()).toBe(false);
    setRememberingEnabled(true);
    expect(rememberingEnabled()).toBe(true);
    expect(window.localStorage.getItem(REMEMBER_PREFERENCE_KEY)).toBeNull();
  });

  it("follows the stored preference when another tab changes it", () => {
    setRememberingEnabled(false);
    expect(rememberingEnabled()).toBe(false);
    // Another tab turns remembering back on, then off again.
    window.localStorage.removeItem(REMEMBER_PREFERENCE_KEY);
    expect(rememberingEnabled()).toBe(true);
    window.localStorage.setItem(REMEMBER_PREFERENCE_KEY, "off");
    expect(rememberingEnabled()).toBe(false);
  });

  it("forgets on request", () => {
    rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password");
    forgetAccount();
    expect(readRemembered()).toBeNull();
  });

  it("never throws when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    expect(readRemembered()).toBeNull();
    expect(rememberingEnabled()).toBe(true);
    expect(rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password")).toBe(false);
    expect(() => forgetAccount()).not.toThrow();
    // The choice still holds for this visit.
    expect(() => setRememberingEnabled(false)).not.toThrow();
    expect(rememberingEnabled()).toBe(false);
  });

  it("never throws when the storage object itself is unavailable", () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    expect(readRemembered()).toBeNull();
    expect(rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password")).toBe(false);
  });
});

describe("recording a sign-in", () => {
  const me = (body: unknown, ok = true) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => body })));

  it("remembers the account the session reports, not anything typed", async () => {
    me({ user: { name: "Gibson Bell", email: "gibson@weeklywildcat.com" } });
    await recordSignIn("/api/users/me", "saved-password");
    expect(readRemembered()).toMatchObject({ email: "gibson@weeklywildcat.com", method: "saved-password", firstName: "Gibson" });
    expect(fetch).toHaveBeenCalledWith("/api/users/me", expect.objectContaining({ credentials: "same-origin", cache: "no-store" }));
  });

  it("still remembers the signed-in account when the authenticated portrait lookup fails", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ user: { name: "Gibson Bell", email: "gibson@weeklywildcat.com", linkedPerson: 12 } }) })
      .mockRejectedValueOnce(new TypeError("offline")));
    await recordSignIn("/api/users/me", "google");
    expect(fetch).toHaveBeenCalledWith("/api/people/12?depth=1&select[portrait]=true", expect.objectContaining({ credentials: "same-origin", cache: "no-store" }));
    expect(readRemembered()).toMatchObject({ email: "gibson@weeklywildcat.com", firstName: "Gibson" });
    expect(readRemembered()?.avatar).toBeUndefined();
  });

  it("leaves what is remembered alone when the session cannot be read", async () => {
    rememberAccount({ name: "Gibson", email: "gibson@weeklywildcat.com" }, "password");
    const before = window.localStorage.getItem(REMEMBERED_KEY);
    me({ user: null });
    await recordSignIn("/api/users/me", "google");
    me({}, false);
    await recordSignIn("/api/users/me", "google");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await expect(recordSignIn("/api/users/me", "google")).resolves.toBeUndefined();
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBe(before);
  });

  it("does not bring back an account forgotten while the session was being read", async () => {
    let release!: () => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise(resolve => {
      release = () => resolve({ ok: true, json: async () => ({ user: { name: "Gibson Bell", email: "gibson@weeklywildcat.com" } }) });
    })));
    const pending = recordSignIn("/api/users/me", "google");
    // "Sign out and forget this account", here or in another tab, before the response arrives.
    forgetAccount();
    release();
    await pending;
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
    // A sign-in that starts afterwards is remembered as usual.
    me({ user: { name: "Gibson Bell", email: "gibson@weeklywildcat.com" } });
    await recordSignIn("/api/users/me", "google");
    expect(readRemembered()?.email).toBe("gibson@weeklywildcat.com");
  });

  it("does not even ask when remembering is off", async () => {
    setRememberingEnabled(false);
    me({ user: { name: "Gibson", email: "gibson@weeklywildcat.com" } });
    await recordSignIn("/api/users/me", "password");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("redirect sign-in handoff", () => {
  afterEach(() => { document.cookie = "byline-signed-in=; Path=/; Max-Age=0"; });

  it("is a method-only, short-lived, server-set cookie", () => {
    const cookie = signInHandoffCookie(true, "google");
    expect(cookie).toContain("__Host-byline-signed-in=google");
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/);
    expect(cookie).toMatch(/Path=\//);
    expect(cookie).not.toMatch(/HttpOnly/);
    expect(signInHandoffCookie(false, "google")).toContain("byline-signed-in=google");
    expect(signInHandoffCookie(false, "google")).not.toContain("__Host-");
    const age = new Date(cookie.match(/Expires=([^;]+)/)![1]!).getTime() - Date.now();
    expect(age).toBeGreaterThan(0);
    expect(age).toBeLessThanOrEqual(121_000);
  });

  it("is taken once and cleared", () => {
    expect(takeSignInHandoff()).toBeNull();
    document.cookie = "byline-signed-in=google; Path=/";
    expect(takeSignInHandoff()).toBe("google");
    expect(takeSignInHandoff()).toBeNull();
  });

  it("ignores values it does not know", () => {
    document.cookie = "byline-signed-in=password; Path=/";
    expect(takeSignInHandoff()).toBeNull();
    document.cookie = "byline-signed-in=; Path=/; Max-Age=0";
  });
});
