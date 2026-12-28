// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// No unsaved work in these tests: guarded navigation proceeds at once.
vi.mock("../src/ui/shell/navigation", () => ({ useShellNavigation: () => ({ runGuarded: (proceed: () => void) => proceed() }) }));

const { readRemembered, rememberAccount } = await import("../src/auth/remembered-account");
// Signing out ends on a page load in the browser, so each test gets a fresh sign-out store.
// The portal root is re-imported with it, so the prompt and its overlay share one portal context.
let signOutModule: typeof import("../src/ui/shell/sign-out");
let AdminRoot: typeof import("@byline/newsroom-ui/components/admin-root").AdminRoot;

let root: Root | null = null;
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const assign = vi.fn();
const fetchMock = vi.fn(async () => new Response(null, { status: 200 }));

function SignOutButton() {
  const { signOut, signingOut } = signOutModule.useSignOut("/api/users/logout", "/admin/login");
  return <button type="button" onClick={signOut}>{signingOut ? "Signing out…" : "Sign out"}</button>;
}

async function render() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // The prompt is mounted apart from the button that asks, as the shell mounts it apart from the menu.
  await act(async () => root!.render(<><SignOutButton /><AdminRoot toaster={false}><signOutModule.SignOutPrompt /></AdminRoot></>));
  await act(tick);
}

const click = async (element: Element | null | undefined) => {
  expect(element).toBeTruthy();
  await act(async () => (element as HTMLElement).click());
  await act(tick);
};
const button = (name: string) => Array.from(document.querySelectorAll("button")).find((item) => item.textContent === name);
const prompt = () => document.querySelector('[role="alertdialog"]');

beforeEach(async () => {
  vi.resetModules();
  signOutModule = await import("../src/ui/shell/sign-out");
  ({ AdminRoot } = await import("@byline/newsroom-ui/components/admin-root"));
  window.localStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, assign } });
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  assign.mockClear();
  fetchMock.mockClear();
});

describe("Sign out", () => {
  it("signs out at once when this device remembers no account", async () => {
    await render();
    await click(button("Sign out"));
    expect(prompt()).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/users/logout", expect.objectContaining({ method: "POST" }));
    expect(assign).toHaveBeenCalledWith("/admin/login");
  });

  it("asks whether to keep a remembered account, and keeps it", async () => {
    rememberAccount({ name: "Sam Staff", email: "staff@weeklywildcat.com" }, "password");
    await render();
    await click(button("Sign out"));
    expect(prompt()?.textContent).toContain("Keep your account saved on this device?");
    expect(fetchMock).not.toHaveBeenCalled();
    await click(button("Keep and sign out"));
    expect(readRemembered()).toMatchObject({ email: "staff@weeklywildcat.com" });
    expect(assign).toHaveBeenCalledWith("/admin/login");
  });

  it("forgets the account before signing out when asked", async () => {
    rememberAccount({ name: "Sam Staff", email: "staff@weeklywildcat.com" }, "password");
    await render();
    await click(button("Sign out"));
    await click(button("Forget and sign out"));
    expect(readRemembered()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(assign).toHaveBeenCalledWith("/admin/login");
  });

  it("stays signed in when the question is cancelled", async () => {
    rememberAccount({ name: "Sam Staff", email: "staff@weeklywildcat.com" }, "password");
    await render();
    await click(button("Sign out"));
    await click(button("Cancel"));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readRemembered()).not.toBeNull();
  });
});
