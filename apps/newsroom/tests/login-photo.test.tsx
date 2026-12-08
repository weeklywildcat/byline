// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { LoginPhoto } = await import("../src/auth/LoginPhoto");

const MEDIA = "(min-width: 900px) and (orientation: landscape)";
const next = { id: "next-photo", srcSet: "https://images.unsplash.com/next?w=1280 1280w", sizes: "50vw" };
let root: Root | null = null;
let matches = true;
let saveData = false;
const warmed: Array<{ srcset: string; sizes: string; onload: (() => void) | null }> = [];

class FakeImage {
  srcset = "";
  sizes = "";
  referrerPolicy = "";
  decoding = "";
  onload: (() => void) | null = null;
  constructor() { warmed.push(this); }
}

beforeEach(() => {
  matches = true;
  saveData = false;
  warmed.length = 0;
  document.cookie = "byline-login-photo=; max-age=0; path=/";
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === MEDIA && matches }));
  vi.stubGlobal("Image", FakeImage);
  Object.defineProperty(navigator, "connection", { configurable: true, get: () => ({ saveData }) });
  vi.stubGlobal("requestIdleCallback", (run: () => void) => { run(); return 1; });
  vi.stubGlobal("cancelIdleCallback", () => {});
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function renderLoaded(props: { next?: typeof next }) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<LoginPhoto srcSet="https://images.unsplash.com/now?w=1280 1280w" sizes="50vw" media={MEDIA} {...props} />));
  await act(async () => host.querySelector("img")!.dispatchEvent(new Event("load")));
}

describe("LoginPhoto", () => {
  it("fetches the next visit's photo after this one loads, and names it only once it has arrived", async () => {
    await renderLoaded({ next });
    expect(warmed).toHaveLength(1);
    expect(warmed[0]).toMatchObject({ srcset: next.srcSet, sizes: next.sizes });
    expect(document.cookie).not.toContain("byline-login-photo=next-photo");
    warmed[0]!.onload?.();
    expect(document.cookie).toContain("byline-login-photo=next-photo");
  });

  it("fetches nothing ahead where the panel is hidden or the reader saves data", async () => {
    matches = false;
    await renderLoaded({ next });
    expect(warmed).toHaveLength(0);
    await act(async () => root?.unmount());
    matches = true;
    saveData = true;
    await renderLoaded({ next });
    expect(warmed).toHaveLength(0);
  });

  it("fetches nothing ahead without a next photo or with a malformed id", async () => {
    await renderLoaded({});
    await act(async () => root?.unmount());
    await renderLoaded({ next: { ...next, id: "bad id;" } });
    expect(warmed).toHaveLength(0);
  });
});
