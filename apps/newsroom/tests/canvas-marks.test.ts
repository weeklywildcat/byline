import { describe, expect, it, vi } from "vitest";
import { noteSpot, suggestionSpots } from "../src/ui/collab/canvas-marks";
import { modesFor } from "../src/ui/collab/modes";

// Only painting needs the editor itself, and Node can't load its stylesheets.
vi.mock("@byline/editor/client", () => ({ highlight: () => undefined, clearHighlight: () => undefined }));

const p = (text: string) => ({ type: "paragraph", version: 1, children: [{ type: "text", version: 1, text, format: 0, style: "", mode: "normal", detail: 0 }] });
const canvas = (...texts: string[]) => ({ passages: () => texts.map((text, index) => ({ id: `1:${index}`, text })) }) as never;

describe("marks on the article", () => {
  const before = "The council met on Tuesday.";
  const anchor = { generation: "g1", passage: "1:0", before, start: before.indexOf("Tuesday"), end: before.indexOf("Tuesday") + 7, quote: "Tuesday" } as never;

  it("keeps a comment on its words as others are typed around them", () => {
    const now = "Last week the council met on Tuesday.";
    const spot = noteSpot(canvas(now), anchor, "g1")!;
    expect(now.slice(spot.start, spot.end)).toBe("Tuesday");
  });

  it("has no place for a comment whose words, passage or draft are gone", () => {
    expect(noteSpot(canvas("The council met on Friday."), anchor, "g1")).toBeNull();
    expect(noteSpot(canvas(), anchor, "g1")).toBeNull();
    expect(noteSpot(canvas(before), anchor, "g2")).toBeNull();
  });

  it("marks a new passage at the end of the one before it, and nothing from another draft", () => {
    const added = { generation: "g1", passages: [], after: "1:0", base: [], proposed: [p("It adjourned.")] };
    expect(suggestionSpots(canvas(before), added, "g1")).toEqual([{ passage: "1:0", start: before.indexOf("Tuesday"), end: before.length, change: "changed" }]);
    expect(suggestionSpots(canvas(before), added, "g2")).toEqual([]);
    expect(suggestionSpots(canvas(before), { ...added, after: "9:9" }, "g1")).toEqual([]);
  });
});

describe("editing modes", () => {
  it("offers only what the server would allow", () => {
    expect(modesFor("write", false)).toEqual(["writing", "suggesting", "viewing"]);
    expect(modesFor("suggest", false)).toEqual(["suggesting", "viewing"]);
    expect(modesFor("view", false)).toEqual(["viewing"]);
    // Suggestions belong to the main draft; an alternative is written in or read.
    expect(modesFor("write", true)).toEqual(["writing", "viewing"]);
    expect(modesFor("suggest", true)).toEqual(["viewing"]);
  });
});
