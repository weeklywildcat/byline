// @vitest-environment jsdom
import { trackInputLayout, touchLayoutOverride } from "@byline/newsroom-ui/lib/input-layout";
import { useTouchLayout } from "@byline/newsroom-ui/lib/hooks";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
let cleanup: (() => void) | undefined;
let marker: HTMLElement | undefined;
let frames: Map<number, FrameRequestCallback>;
let nextFrame = 0;

function Probe() { return <output>{useTouchLayout() ? "touch" : "mouse"}</output>; }
const mode = () => document.documentElement.getAttribute("data-byline-input-mode");
const rendered = () => host.textContent;

function pointer(type: string, pointerType: string, pointerId = 1, movementX = 0, buttons = 0) {
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { pointerType, pointerId, movementX, movementY: 0, buttons });
  act(() => window.dispatchEvent(event));
}

function flushFrame() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach(run => run(0));
  });
}

function mountChromebook() {
  marker = document.createElement("span");
  marker.id = "byline-chromebook-input";
  document.body.append(marker);
  act(() => root.render(<Probe />));
  expect(rendered()).toBe("mouse");
  act(() => { cleanup = trackInputLayout(); });
}

beforeEach(() => {
  frames = new Map();
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(any-pointer: coarse)", addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { const id = ++nextFrame; frames.set(id, callback); return id; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => { frames.delete(id); });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => { root.unmount(); cleanup?.(); });
  cleanup = undefined;
  marker?.remove();
  marker = undefined;
  host.remove();
  vi.unstubAllGlobals();
});

describe("Chromebook touch layout", () => {
  it("starts compact even with coarse capability, follows touch and mouse repeatedly, and never changes during a pointer gesture", () => {
    mountChromebook();
    expect(mode()).toBe("mouse");
    pointer("pointerdown", "touch");
    flushFrame();
    expect(rendered()).toBe("mouse");
    pointer("pointerup", "touch");
    expect(rendered()).toBe("mouse"); // click still uses the original layout
    flushFrame();
    expect(rendered()).toBe("touch");
    expect(mode()).toBe("touch");

    pointer("pointermove", "mouse"); // stationary events aren't user input
    flushFrame();
    expect(rendered()).toBe("touch");
    pointer("pointermove", "mouse", 2, 5);
    flushFrame();
    expect(rendered()).toBe("mouse");

    pointer("pointerdown", "touch");
    pointer("pointercancel", "touch"); // e.g. starting a finger scroll
    flushFrame();
    expect(rendered()).toBe("touch");

    pointer("pointerdown", "mouse", 2);
    pointer("pointerup", "mouse", 2);
    flushFrame();
    expect(rendered()).toBe("mouse");
  });

  it("waits until all fingers leave and treats a contacting pen as touch, not pen hover", () => {
    mountChromebook();
    pointer("pointermove", "pen", 3, 2);
    flushFrame();
    expect(rendered()).toBe("mouse");
    pointer("pointerdown", "touch", 1);
    pointer("pointerdown", "pen", 3);
    pointer("pointerup", "touch", 1);
    flushFrame();
    expect(rendered()).toBe("mouse");
    pointer("pointerup", "pen", 3);
    flushFrame();
    expect(rendered()).toBe("touch");
    act(() => window.dispatchEvent(new Event("wheel")));
    flushFrame();
    expect(rendered()).toBe("mouse");
  });

  it("does not replace an open popup; applies the latest input after it closes", async () => {
    mountChromebook();
    const popup = document.createElement("div");
    popup.dataset.slot = "dialog-content";
    popup.dataset.open = "";
    document.body.append(popup);
    try {
      pointer("pointerdown", "touch");
      pointer("pointerup", "touch");
      flushFrame();
      expect(rendered()).toBe("mouse");
      popup.removeAttribute("data-open");
      await act(async () => { await Promise.resolve(); });
      flushFrame();
      expect(rendered()).toBe("touch");
    } finally { popup.remove(); }
  });

  it("leaves non-Chromebook touch devices on their native touch layout", () => {
    act(() => root.render(<Probe />));
    expect(touchLayoutOverride()).toBeNull();
    expect(rendered()).toBe("touch");
    pointer("pointermove", "mouse", 2, 8);
    flushFrame();
    expect(mode()).toBeNull();
    expect(rendered()).toBe("touch");
  });
});
