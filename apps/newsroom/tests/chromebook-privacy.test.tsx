// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChromebookLoginGate, ChromebookPrivacyReminder } from "../src/ui/ChromebookPrivacy";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

function mount() {
  root = createRoot(host);
  act(() => root.render(<><ChromebookLoginGate><div data-login-form="">Sign-in controls</div></ChromebookLoginGate><ChromebookPrivacyReminder /></>));
}

function button(label: string) {
  return [...host.querySelectorAll("button")].find((element) => element.textContent === label)!;
}
function click(element: HTMLElement) {
  act(() => element.click());
}
const form = () => host.querySelector("[data-login-form]");
const reminder = () => host.querySelector('[aria-label="Chromebook privacy warning"]');

beforeEach(() => {
  // Base UI dispatches a PointerEvent to its native checkbox input; jsdom lacks it.
  vi.stubGlobal("PointerEvent", MouseEvent);
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  mount();
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Chromebook privacy notice", () => {
  it("gates the sign-in controls until acknowledged and keeps the newsroom reminder", () => {
    expect(form()).toBeNull();
    expect(button("Acknowledge and continue").disabled).toBe(true);
    click(host.querySelector<HTMLElement>('[role="checkbox"]')!);
    expect(button("Acknowledge and continue").disabled).toBe(false);
    click(button("Acknowledge and continue"));
    expect(form()).not.toBeNull();
    expect(reminder()).not.toBeNull();
    expect(window.localStorage.length).toBe(0);
    act(() => root.unmount());
    mount();
    expect(form()).toBeNull();
  });

  it("remembers a personal Chromebook in this browser, hides the reminder, and allows resetting it", () => {
    click(button("This is a personal Chromebook"));
    expect(form()).not.toBeNull();
    expect(reminder()).toBeNull();
    act(() => root.unmount());
    mount();
    expect(form()).not.toBeNull();
    expect(reminder()).toBeNull();
    click(button("Show Chromebook privacy warning again"));
    expect(form()).toBeNull();
    expect(reminder()).not.toBeNull();
    expect(button("Acknowledge and continue").disabled).toBe(true);
  });

  it("reports when a previously saved preference cannot be reset", () => {
    click(button("This is a personal Chromebook"));
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    click(button("Show Chromebook privacy warning again"));
    expect(form()).not.toBeNull();
    expect(host.textContent).toContain("could not reset the preference");
  });

  it("keeps the warning when storage is blocked and lets the reporter continue for the visit", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("blocked", "SecurityError"); });
    click(button("This is a personal Chromebook"));
    expect(form()).not.toBeNull();
    expect(reminder()).not.toBeNull();
    expect(host.textContent).toContain("could not save the preference");
    act(() => root.unmount());
    mount();
    expect(form()).toBeNull();
  });
});
