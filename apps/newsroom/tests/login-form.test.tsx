// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const quick = vi.hoisted(() => ({
  supportsImmediateUI: vi.fn(async () => false),
  chooseSavedPassword: vi.fn(async (): Promise<{ email: string; password: string } | null> => null),
  postAuth: vi.fn(async (_url: string, _data?: unknown) => ({ ok: true, status: 200, json: async () => ({}) }) as Response),
  waitForBinding: vi.fn(async (_base: string) => true),
  navigate: vi.fn(),
}));
vi.mock("../src/auth/quick-sign-in", () => quick);
vi.mock("next/script", () => ({ default: () => null }));
vi.mock("@simplewebauthn/browser", () => ({ startAuthentication: vi.fn(async () => ({ id: "credential" })) }));

const { LoginForm } = await import("../src/auth/LoginForm");
const { REMEMBERED_KEY, REMEMBER_PREFERENCE_KEY, setRememberingEnabled } = await import("../src/auth/remembered-account");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const google = {
  clientId: "fixture.apps.googleusercontent.com", domain: "weeklywildcat.com",
  href: "/google", challengeUrl: "/challenge", credentialUrl: "/credential",
};
type Props = Partial<Parameters<typeof LoginForm>[0]>;

let host: HTMLDivElement;
let root: Root;

async function flush() {
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}
async function mount(props: Props = {}) {
  root = createRoot(host);
  act(() => root.render(<LoginForm google={google} googleFailed={false} endpoint="/api/users/login" meUrl="/api/users/me"
    returnTo="/admin/stories" forgotHref="/forgot" passkeyBase="/api/byline/auth/passkey" dbscBase={null} {...props} />));
  await flush();
}
async function remount(props: Props = {}) {
  act(() => root.unmount());
  host.replaceChildren();
  await mount(props);
}
const text = () => host.textContent ?? "";
const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(element => element.textContent?.trim() === label);
const visibleButton = (label: string) => {
  const found = button(label);
  return found && !found.closest("[hidden], [inert]") ? found : undefined;
};
const email = () => host.querySelector<HTMLInputElement>('input[name="email"]');
const alertText = () => host.querySelector('[role="alert"]')?.textContent ?? "";
async function click(element: HTMLElement | null | undefined) {
  if (!element) throw new Error("Missing element");
  await act(async () => { element.click(); });
  await flush();
}
function fill(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => { setter.call(input, value); input.dispatchEvent(new Event("input", { bubbles: true })); });
}
async function submitPassword(address = "typed@weeklywildcat.com", password = "secret") {
  fill(email()!, address);
  fill(host.querySelector<HTMLInputElement>('input[name="password"]')!, password);
  await act(async () => { host.querySelector("form")!.requestSubmit(); });
  await flush();
}
const remember = (extra: Record<string, unknown> = {}) => window.localStorage.setItem(REMEMBERED_KEY, JSON.stringify({
  version: 1, firstName: "Gibson", initials: "GB", email: "gibson@weeklywildcat.com", method: "password", at: Date.now() - 1000, ...extra,
}));
const stored = () => JSON.parse(window.localStorage.getItem(REMEMBERED_KEY) ?? "null");
function session(user: unknown = { name: "Gibson Bell", email: "gibson@weeklywildcat.com" }) {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ user }) })));
}
const respond = (status: number) => quick.postAuth.mockResolvedValueOnce({ ok: status < 300, status, json: async () => ({}) } as Response);

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("PublicKeyCredential", class {});
  window.localStorage.clear();
  setRememberingEnabled(true);
  quick.supportsImmediateUI.mockResolvedValue(false);
  quick.chooseSavedPassword.mockReset();
  quick.chooseSavedPassword.mockResolvedValue(null);
  quick.waitForBinding.mockResolvedValue(true);
  quick.postAuth.mockReset();
  quick.postAuth.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) } as Response);
  quick.navigate.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("first-time sign-in", () => {
  it("leads with Google, keeps other methods one quiet action away, and has no greeting", async () => {
    await mount();
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
    expect(text()).toContain("Use your @weeklywildcat.com account.");
    expect(text()).not.toMatch(/Welcome/);
    expect(host.querySelector('[data-slot="avatar"]')).toBeNull();
    expect(email()).toBeNull();
    const other = button("Other sign-in options")!;
    expect(other.getAttribute("aria-expanded")).toBe("false");
    expect(visibleButton("Use email and password")).toBeUndefined();
    await click(other);
    expect(other.getAttribute("aria-expanded")).toBe("true");
    expect(visibleButton("Use email and password")).toBeDefined();
    expect(visibleButton("Sign in with a passkey")).toBeDefined();
    expect(button("Not you?")).toBeUndefined();
  });

  it("switches from Google to the password form and back", async () => {
    await mount();
    await click(button("Other sign-in options"));
    await click(button("Use email and password"));
    expect(email()).not.toBeNull();
    expect(host.querySelector('a[href="/google"]')).toBeNull();
    expect(email()!.value).toBe("");
    expect(host.querySelector('input[name="password"]')?.getAttribute("autocomplete")).toBe("current-password");
    expect(email()!.getAttribute("autocomplete")).toBe("username");
    expect(visibleButton("Use your Google account")).toBeUndefined();
    await click(button("Other sign-in options"));
    await click(button("Use your Google account"));
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
  });

  it("leads with email and password on a Chromebook and keeps Google as an option", async () => {
    await mount({ showPasswordByDefault: true, passkeyBase: null });
    expect(email()).not.toBeNull();
    expect(visibleButton("Sign in")).toBeDefined();
    expect(button("Sign in with a passkey")).toBeUndefined();
    await click(button("Other sign-in options"));
    expect(visibleButton("Use your Google account")).toBeDefined();
  });

  it("is only a password form when nothing else is configured", async () => {
    await mount({ google: null, passkeyBase: null });
    expect(email()).not.toBeNull();
    expect(button("Other sign-in options")).toBeUndefined();
  });

  it("opens the password form with an explanation when Google fails, keeping Google's redirect flow one action away", async () => {
    await mount({ googleFailed: true });
    expect(email()).not.toBeNull();
    expect(alertText()).toContain("Google sign-in didn’t complete");
    expect(host.querySelector("#byline-other-options")?.hasAttribute("inert")).toBe(true);
    await click(button("Other sign-in options"));
    expect(host.querySelector("#byline-other-options")?.hasAttribute("inert")).toBe(false);
    expect(host.querySelector('#byline-other-options a[href="/google"]')?.textContent).toBe("Continue with Google");
  });

  it("shows a spinner on the action in flight and holds the others", async () => {
    let finish!: (response: Response) => void;
    quick.postAuth.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await mount({ google: null });
    fill(email()!, "typed@weeklywildcat.com");
    fill(host.querySelector<HTMLInputElement>('input[name="password"]')!, "secret");
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(button("Signing in…")?.disabled).toBe(true);
    expect(button("Signing in…")?.querySelector('[data-slot="spinner"]')).not.toBeNull();
    expect(button("Sign in with a passkey")?.disabled).toBe(true);
    session();
    await act(async () => { finish({ ok: true, status: 200, json: async () => ({}) } as Response); });
    await flush();
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });

  it("links to password reset, or tells people to ask an administrator", async () => {
    await mount({ google: null });
    expect(host.querySelector('a[href="/forgot"]')?.textContent).toBe("Forgot password?");
    await remount({ google: null, forgotHref: null });
    expect(text()).toContain("Ask a newsroom administrator");
  });
});

describe("returning sign-in", () => {
  it("greets by name with one action for the last method and the email prefilled", async () => {
    remember();
    await mount();
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
    expect(host.querySelector('[data-slot="avatar-fallback"]')?.textContent).toBe("GB");
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
    expect(host.querySelector('a[href="/google"]')).toBeNull();
    expect(visibleButton("Sign in")).toBeDefined();
    expect(visibleButton("Other sign-in options")).toBeDefined();
    expect(visibleButton("Not you?")).toBeDefined();
    // Every other method is behind the one quiet action, not beside the primary one.
    expect(visibleButton("Sign in with a passkey")).toBeUndefined();
  });

  it("greets without a name when the account has none", async () => {
    remember({ firstName: null, initials: "G" });
    await mount();
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back.");
  });

  it("leads with a passkey when that was the last method", async () => {
    remember({ method: "passkey" });
    await mount();
    expect(visibleButton("Sign in with a passkey")).toBeDefined();
    expect(email()).toBeNull();
    await click(button("Other sign-in options"));
    expect(visibleButton("Use email and password")).toBeDefined();
  });

  it("falls back to the password form when passkeys are unavailable", async () => {
    remember({ method: "passkey" });
    vi.stubGlobal("PublicKeyCredential", undefined);
    await mount();
    expect(button("Sign in with a passkey")).toBeUndefined();
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
    vi.stubGlobal("PublicKeyCredential", class {});
    await remount({ passkeyBase: null });
    expect(email()).not.toBeNull();
  });

  it("falls from a passkey to a saved password before the password form", async () => {
    remember({ method: "passkey" });
    quick.supportsImmediateUI.mockResolvedValue(true);
    await mount({ passkeyBase: null });
    expect(visibleButton("Use saved password")).toBeDefined();
    expect(email()).toBeNull();
  });

  it("leads with a saved password only where the browser supports Immediate UI, and never opens the picker itself", async () => {
    remember({ method: "saved-password" });
    quick.supportsImmediateUI.mockResolvedValue(true);
    await mount();
    expect(visibleButton("Use saved password")).toBeDefined();
    expect(quick.chooseSavedPassword).not.toHaveBeenCalled();
    // Without Immediate UI a passkey leads, then email and password.
    quick.supportsImmediateUI.mockResolvedValue(false);
    await remount();
    expect(button("Use saved password")).toBeUndefined();
    expect(visibleButton("Sign in with a passkey")).toBeDefined();
    expect(email()).toBeNull();
    await remount({ passkeyBase: null });
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
  });

  it("leads with Google when that was the last method, or falls back when it is not configured", async () => {
    remember({ method: "google" });
    await mount();
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
    expect(email()).toBeNull();
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
    // Without Google: a passkey, then a saved password, then email and password.
    quick.supportsImmediateUI.mockResolvedValue(true);
    await remount({ google: null });
    expect(visibleButton("Sign in with a passkey")).toBeDefined();
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
    await remount({ google: null, passkeyBase: null });
    expect(visibleButton("Use saved password")).toBeDefined();
    quick.supportsImmediateUI.mockResolvedValue(false);
    await remount({ google: null, passkeyBase: null });
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
  });

  it("keeps email and password first for someone who last used it, whatever else is on offer", async () => {
    remember({ method: "password" });
    quick.supportsImmediateUI.mockResolvedValue(true);
    await mount();
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
  });

  it("treats a stale, corrupted or tampered record as a first-time visit", async () => {
    window.localStorage.setItem(REMEMBERED_KEY, "{");
    await mount();
    expect(host.querySelector("h2")).toBeNull();
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
    window.localStorage.setItem(REMEMBERED_KEY, JSON.stringify({ version: 1, email: "x" }));
    await remount();
    expect(host.querySelector("h2")).toBeNull();
    remember({ at: Date.now() - 91 * 24 * 60 * 60 * 1000 });
    await remount();
    expect(host.querySelector("h2")).toBeNull();
  });

  it("“Not you?” forgets the account and shows the first-time view at once", async () => {
    remember();
    await mount();
    await click(button("Not you?"));
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
    expect(host.querySelector("h2")).toBeNull();
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
    expect(email()).toBeNull();
  });

  it("follows changes made in another tab", async () => {
    await mount();
    expect(host.querySelector("h2")).toBeNull();
    remember({ method: "google" });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: REMEMBERED_KEY })); });
    expect(host.querySelector("h2")?.textContent).toBe("Welcome back, Gibson.");
    window.localStorage.removeItem(REMEMBERED_KEY);
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: REMEMBERED_KEY })); });
    expect(host.querySelector("h2")).toBeNull();
  });
});

describe("remembering preference", () => {
  it("is on by default; turning it off stops the next sign-in from being remembered", async () => {
    await mount();
    const toggle = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    await click(toggle);
    expect(window.localStorage.getItem(REMEMBER_PREFERENCE_KEY)).toBe("off");
    session();
    await click(button("Other sign-in options"));
    await click(button("Use email and password"));
    await submitPassword();
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBeNull();
  });

  it("ignores a record while remembering is off", async () => {
    remember();
    setRememberingEnabled(false);
    remember();
    await mount();
    expect(host.querySelector("h2")).toBeNull();
  });
});

describe("successful sign-in", () => {
  it("remembers the account the session belongs to, not the email that was typed", async () => {
    session({ name: "Maycie Hart", email: "maycie@weeklywildcat.com" });
    await mount({ google: null });
    await submitPassword("MAYCIE@example.test");
    expect(quick.postAuth).toHaveBeenCalledWith("/api/users/login", { email: "MAYCIE@example.test", password: "secret" });
    expect(stored()).toMatchObject({ firstName: "Maycie", initials: "MH", email: "maycie@weeklywildcat.com", method: "password" });
    expect(Object.keys(stored()).sort()).toEqual(["at", "email", "firstName", "initials", "method", "version"]);
    expect(JSON.stringify(stored())).not.toContain("secret");
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });

  it("replaces the remembered account with the one that actually signed in", async () => {
    remember({ method: "passkey" });
    session({ name: "Maycie Hart", email: "maycie@weeklywildcat.com" });
    await mount();
    await click(button("Other sign-in options"));
    await click(button("Use email and password"));
    await submitPassword("gibson@weeklywildcat.com");
    expect(stored()).toMatchObject({ firstName: "Maycie", email: "maycie@weeklywildcat.com", method: "password" });
  });

  it("records a saved password, and the account the picker actually chose", async () => {
    remember({ method: "saved-password" });
    quick.supportsImmediateUI.mockResolvedValue(true);
    quick.chooseSavedPassword.mockResolvedValue({ email: "maycie@weeklywildcat.com", password: "hunter2" });
    session({ name: "Maycie Hart", email: "maycie@weeklywildcat.com" });
    await mount();
    await click(button("Use saved password"));
    expect(quick.postAuth).toHaveBeenCalledWith("/api/users/login", { email: "maycie@weeklywildcat.com", password: "hunter2" });
    expect(stored()).toMatchObject({ method: "saved-password", firstName: "Maycie" });
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });

  it("reveals the password form, without an error, when the browser has no saved password to offer", async () => {
    remember({ method: "saved-password" });
    quick.supportsImmediateUI.mockResolvedValue(true);
    await mount();
    await click(button("Use saved password"));
    expect(quick.chooseSavedPassword).toHaveBeenCalledTimes(1);
    expect(email()!.value).toBe("gibson@weeklywildcat.com");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(quick.postAuth).not.toHaveBeenCalled();
  });

  it("records a passkey", async () => {
    remember({ method: "password" });
    session();
    await mount();
    await click(button("Other sign-in options"));
    await click(button("Sign in with a passkey"));
    expect(quick.postAuth).toHaveBeenNthCalledWith(1, "/api/byline/auth/passkey/options");
    expect(quick.postAuth).toHaveBeenNthCalledWith(2, "/api/byline/auth/passkey/verify", { credential: { id: "credential" }, dbsc: false });
    expect(stored()).toMatchObject({ method: "passkey", email: "gibson@weeklywildcat.com" });
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });

  it("signs in even when the account cannot be read afterwards", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("offline"); }));
    await mount({ google: null });
    await submitPassword();
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
    expect(stored()).toBeNull();
  });

  it("signs in when browser storage is blocked entirely", async () => {
    session();
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    await mount({ google: null });
    expect(email()).not.toBeNull();
    await submitPassword();
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });
});

describe("failed sign-in", () => {
  it("keeps the remembered account and shows the existing message", async () => {
    remember();
    const before = window.localStorage.getItem(REMEMBERED_KEY);
    session({ name: "Someone Else", email: "else@weeklywildcat.com" });
    respond(401);
    await mount();
    await submitPassword("gibson@weeklywildcat.com", "wrong");
    expect(alertText()).toContain("Couldn’t sign in");
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBe(before);
    expect(quick.navigate).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(email()).not.toBeNull();
  });

  it("explains an unavailable server and a network failure", async () => {
    await mount({ google: null });
    respond(503);
    await submitPassword();
    expect(alertText()).toContain("unavailable right now");
    quick.postAuth.mockRejectedValueOnce(new TypeError("offline"));
    await submitPassword();
    expect(alertText()).toContain("Couldn’t reach the newsroom");
  });

  it("does not forget the account when a passkey is cancelled", async () => {
    remember({ method: "passkey" });
    respond(403);
    await mount();
    await click(button("Sign in with a passkey"));
    expect(alertText()).toContain("Passkey sign-in didn’t complete");
    expect(stored()).toMatchObject({ method: "passkey" });
    expect(visibleButton("Use email and password")).toBeDefined();
  });
});

describe("device-bound sign-in", () => {
  const dbscBase = "/api/byline/auth/dbsc";
  const bindBox = () => host.querySelector<HTMLElement>("details [role=checkbox]");

  it("lives in an advanced disclosure with its warning, and is off by default", async () => {
    await mount({ dbscBase });
    const advanced = host.querySelector("details")!;
    expect(advanced.open).toBe(false);
    expect(advanced.textContent).toContain("experimental");
    expect(advanced.textContent).toContain("Do not use on shared devices");
    expect(bindBox()!.getAttribute("aria-checked")).toBe("false");
  });

  it("is not switched on by remembering an account", async () => {
    remember();
    session();
    await mount({ dbscBase, google: null });
    await submitPassword();
    expect(quick.postAuth).toHaveBeenCalledWith("/api/users/login", expect.anything());
    expect(quick.waitForBinding).not.toHaveBeenCalled();
  });

  it("remembers the underlying method only once binding succeeds", async () => {
    session();
    await mount({ dbscBase, google: null });
    await click(bindBox());
    expect(text()).toContain("Device-bound sign-in is on.");
    respond(202);
    await submitPassword();
    expect(quick.postAuth).toHaveBeenCalledWith(`${dbscBase}/login`, expect.anything());
    expect(quick.waitForBinding).toHaveBeenCalledWith(dbscBase);
    expect(stored()).toMatchObject({ method: "password" });
    expect(quick.navigate).toHaveBeenCalledWith("/admin/stories");
  });

  it("leaves the remembered account alone when binding fails", async () => {
    remember({ method: "passkey" });
    const before = window.localStorage.getItem(REMEMBERED_KEY);
    session({ name: "Maycie Hart", email: "maycie@weeklywildcat.com" });
    quick.waitForBinding.mockResolvedValue(false);
    await mount({ dbscBase, google: null });
    await click(bindBox());
    quick.postAuth.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({}) } as Response);
    respond(202);
    await click(button("Sign in with a passkey"));
    expect(alertText()).toContain("Device-bound sign-in didn’t complete");
    expect(window.localStorage.getItem(REMEMBERED_KEY)).toBe(before);
    expect(quick.navigate).not.toHaveBeenCalled();
  });
});
