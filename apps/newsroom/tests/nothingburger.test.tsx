// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Doc } from "yjs";
import { mergeFields } from "../src/writing/alternatives";
import { fieldsMap, readFields, seedFields, storedValue, writeField } from "../src/collab/fields";

const field = vi.hoisted(() => ({ value: undefined as unknown, setValue: vi.fn() }));
vi.mock("@payloadcms/ui", () => ({ useField: ({ path }: { path: string }) => ({ value: path === "nothingburger" ? field.value : undefined, setValue: field.setValue }) }));
const { StoryNothingburger } = await import("../src/ui/story/StoryNothingburger");

describe("the Nothingburger switch", () => {
  let host: HTMLDivElement;
  let root: Root;
  const render = (disabled = false) => act(async () => root.render(<StoryNothingburger disabled={disabled} />));
  const control = () => host.querySelector<HTMLElement>("[role=switch]")!;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom has no PointerEvent, which the switch dispatches.
    window.PointerEvent ??= MouseEvent as never;
    field.value = undefined;
    field.setValue.mockReset();
    host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it("is off for a story that never set it, and writes the Story's own field", async () => {
    await render();
    expect(host.textContent).toContain("Nothingburger");
    expect(control().getAttribute("aria-checked")).toBe("false");
    await act(async () => control().click());
    expect(field.setValue).toHaveBeenCalledWith(true);
  });

  it("turns off again, and does nothing when the story is read-only", async () => {
    field.value = true;
    await render();
    expect(control().getAttribute("aria-checked")).toBe("true");
    await act(async () => control().click());
    expect(field.setValue).toHaveBeenCalledWith(false);
    field.setValue.mockReset();
    await render(true);
    await act(async () => control().click());
    expect(field.setValue).not.toHaveBeenCalled();
  });
});

describe("in a shared draft", () => {
  it("is carried by the shared document, and an unset value is off rather than a change", () => {
    for (const value of [undefined, null, false]) expect(storedValue("nothingburger", value)).toBe(false);
    const doc = new Doc();
    seedFields(doc, { headline: "Lost sweater found" });
    expect(readFields(doc).nothingburger).toBe(false);
    expect(writeField(doc, "nothingburger", null)).toBe(false);
    expect(writeField(doc, "nothingburger", true)).toBe(true);
    expect(readFields(doc).nothingburger).toBe(true);
  });

  it("leaves a document shared before the switch existed without the field until someone uses it", () => {
    const doc = new Doc();
    seedFields(doc, { headline: "Older story" });
    fieldsMap(doc).delete("nothingburger");
    expect(readFields(doc)).not.toHaveProperty("nothingburger");
    writeField(doc, "nothingburger", true);
    expect(readFields(doc).nothingburger).toBe(true);
  });

  it("is no conflict for an alternative started before the switch existed", () => {
    const merged = mergeFields({ headline: "Same" }, { headline: "Same", nothingburger: true }, { headline: "Same", nothingburger: false });
    expect(merged.find((entry) => entry.field === "nothingburger")).toMatchObject({ state: "same", result: true });
  });
});
