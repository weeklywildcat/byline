import { describe, expect, it } from "vitest";
import { milestoneState } from "@byline/newsroom-screens/collections/collection-model";
import { appendDecisions, normalizeMilestones } from "../src/collections/Collections";

describe("project milestones", () => {
  it("stamps who reached a milestone once, keeps it on later saves, and clears it when un-ticked", () => {
    const [reached] = normalizeMilestones([{ id: "a", label: "  Posters   up ", day: "2027-01-20", done: true }], [], 7);
    expect(reached).toMatchObject({ id: "a", label: "Posters up", day: "2027-01-20", done: true, doneBy: 7 });
    const [kept] = normalizeMilestones([{ id: "a", label: "Posters up", day: "2027-01-20", done: true }], [reached], 9);
    expect(kept).toMatchObject({ doneBy: 7, doneAt: reached!.doneAt });
    const [cleared] = normalizeMilestones([{ id: "a", label: "Posters up", day: "2027-01-20", done: false }], [kept], 9);
    expect(cleared).toMatchObject({ done: false, doneAt: null, doneBy: null });
  });

  it("refuses a milestone without a name or a real day", () => {
    expect(() => normalizeMilestones([{ label: " ", day: "2027-01-20" }], [], 1)).toThrow(/name/);
    expect(() => normalizeMilestones([{ label: "X", day: "2027-02-30" }], [], 1)).toThrow(/date/);
    expect(() => normalizeMilestones([{ label: "X", day: "" }], [], 1)).toThrow(/date/);
  });

  it("reads overdue as a past day, like Story Attention", () => {
    const m = { id: "a", label: "X", day: "2027-01-10", done: false, doneAt: null, doneBy: null };
    expect(milestoneState(m, "2027-01-11")).toBe("overdue");
    expect(milestoneState(m, "2027-01-10")).toBe("today");
    expect(milestoneState(m, "2027-01-09")).toBe("upcoming");
    expect(milestoneState({ ...m, done: true }, "2027-01-11")).toBe("done");
  });
});

describe("project decisions", () => {
  const stored = [{ id: "d1", text: "Gym, not library", decidedBy: 3, decidedAt: "2027-01-01T00:00:00.000Z" }];

  it("appends with the server's author and time, whatever the client sends", () => {
    const next = appendDecisions([...stored, { text: "  Skip flyers  ", decidedBy: 99, decidedAt: "2000-01-01T00:00:00.000Z" }], stored, 4);
    expect(next[0]).toEqual(stored[0]);
    expect(next[1]).toMatchObject({ text: "Skip flyers", decidedBy: 4 });
    expect(next[1]!.decidedAt).not.toBe("2000-01-01T00:00:00.000Z");
  });

  it("refuses edits, removals and reordering of earlier decisions", () => {
    expect(() => appendDecisions([{ ...stored[0], text: "Library" }], stored, 4)).toThrow(/can't be changed/);
    expect(() => appendDecisions([], stored, 4)).toThrow(/can't be changed/);
    expect(() => appendDecisions([{ text: "New" }, ...stored], stored, 4)).toThrow(/can't be changed/);
    expect(() => appendDecisions([...stored, { text: " " }], stored, 4)).toThrow(/Write the decision/);
  });
});
