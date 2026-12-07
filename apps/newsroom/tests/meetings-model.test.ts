import { describe, expect, it } from "vitest";
import { seriesKey } from "../src/collections/Meetings";
import { compareActionItems, isMeetingStatus, seriesLabel, type ActionItem } from "../src/meetings/model";

describe("meeting series", () => {
  it("turns any name into a short series key, and nothing into none", () => {
    expect(seriesKey("  Weekly Budget ")).toBe("weekly-budget");
    expect(seriesKey("Photo desk — Mondays!")).toBe("photo-desk-mondays");
    expect(seriesKey("Café   check_in")).toBe("cafe-check-in");
    expect(seriesKey("x".repeat(200))).toHaveLength(80);
    expect(seriesKey("  !!  ")).toBeNull();
    expect(seriesKey(null)).toBeNull();
  });

  it("reads a key back as a label", () => {
    expect(seriesLabel("weekly-budget")).toBe("Weekly budget");
    expect(seriesLabel(null)).toBe("");
  });

  it("knows the statuses", () => {
    expect(["scheduled", "held", "cancelled"].every(isMeetingStatus)).toBe(true);
    expect(isMeetingStatus("postponed")).toBe(false);
  });
});

describe("action item order", () => {
  const item = (over: Partial<ActionItem>): ActionItem => ({ id: 1, title: "A", assignee: null, due: null, done: false, meeting: { id: 1, title: "Budget", startAt: "2026-12-01T18:00:00.000Z" }, path: "/assignments?item=task-1", ...over });

  it("puts open items first, soonest due, undated after dated, then by meeting and title", () => {
    const rows = [
      item({ id: 1, title: "Done", done: true, due: "2026-12-01T00:00:00.000Z" }),
      item({ id: 2, title: "Undated" }),
      item({ id: 3, title: "Later", due: "2026-12-09T00:00:00.000Z" }),
      item({ id: 4, title: "Sooner", due: "2026-12-03T00:00:00.000Z" }),
      item({ id: 5, title: "Also undated", meeting: { id: 2, title: "Budget", startAt: "2026-11-24T18:00:00.000Z" } })
    ];
    expect(rows.sort(compareActionItems).map((row) => row.title)).toEqual(["Sooner", "Later", "Also undated", "Undated", "Done"]);
  });
});
