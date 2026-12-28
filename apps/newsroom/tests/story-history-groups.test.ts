import { describe, expect, it, vi } from "vitest";

vi.mock("@payloadcms/ui", () => ({}));
const { groups } = await import("../src/ui/story/HistoryTab");

const entry = (id: number, more: Record<string, unknown> = {}) => ({ id, kind: "Autosave", actor: "Maya", attribution: { application: null }, name: null, submitted: false, ...more }) as never;

describe("the history timeline", () => {
  it("folds autosaves in a row by one person into one entry", () => {
    expect(groups([entry(5), entry(4), entry(3, { actor: "Jordan" }), entry(2, { kind: "Publication" }), entry(1)]).map((group) => group.length)).toEqual([2, 1, 1, 1]);
  });
  it("never hides a named or submitted version among autosaves", () => {
    expect(groups([entry(5), entry(4, { name: "Before the rewrite" }), entry(3), entry(2, { submitted: true }), entry(1)]).map((group) => group.length)).toEqual([1, 1, 1, 1, 1]);
  });
});
