import { describe, expect, it } from "vitest";
import { comparePlanned, eventChange, needsDecision, parsePlanKey, planningCounts, type PlannedEvent } from "../src/forward-planning/model";
import { escapeText, foldLine, icalendar } from "../src/forward-planning/ical";

const item = (over: Partial<PlannedEvent> = {}): PlannedEvent => ({
  key: "event-1", eventId: 1, planId: null, title: "Homecoming", startAt: "2026-12-11T00:00:00.000Z", endAt: null, allDay: false, location: null, eventType: null,
  cancelled: false, private: false, decision: null, lead: null, projectId: null, sectionId: null, notes: null, outputs: [], change: null, updatedAt: null,
  can: { plan: false, edit: false, editOutputs: false }, ...over
});

describe("event changes", () => {
  it("flags a move and a cancellation since the plan last saw its event, and nothing else", () => {
    expect(eventChange({ startAt: "2026-12-11T00:00:00.000Z", eventStatus: "scheduled" }, { startAt: "2026-12-11T00:00:00Z", status: "scheduled" })).toBeNull();
    expect(eventChange({ startAt: "2026-12-12T00:00:00.000Z", eventStatus: "scheduled" }, { startAt: "2026-12-11T00:00:00.000Z", status: "scheduled" })).toEqual({ cancelled: false, moved: true, previousStartAt: "2026-12-11T00:00:00.000Z" });
    expect(eventChange({ startAt: "2026-12-11T00:00:00.000Z", eventStatus: "canceled" }, { startAt: "2026-12-11T00:00:00.000Z", status: "scheduled" })).toEqual({ cancelled: true, moved: false, previousStartAt: null });
    // Already acknowledged as cancelled.
    expect(eventChange({ startAt: "2026-12-11T00:00:00.000Z", eventStatus: "canceled" }, { startAt: "2026-12-11T00:00:00.000Z", status: "canceled" })).toBeNull();
  });
});

describe("forward planning rules", () => {
  it("needs a decision when there is no plan or no decision, unless the event is off", () => {
    expect(needsDecision(item())).toBe(true);
    expect(needsDecision(item({ decision: "undecided" }))).toBe(true);
    expect(needsDecision(item({ decision: "cover" }))).toBe(false);
    expect(needsDecision(item({ cancelled: true }))).toBe(false);
  });

  it("counts undecided, changed and covered events", () => {
    const counts = planningCounts([item(), item({ key: "plan-1", decision: "cover" }), item({ key: "plan-2", decision: "cover", cancelled: true, change: { cancelled: true, moved: false, previousStartAt: null } }), item({ key: "plan-3", decision: "skip" })]);
    expect(counts).toEqual({ undecided: 1, changed: 1, covering: 1 });
  });

  it("orders by time, then changed before undecided before the rest", () => {
    const sorted = [item({ key: "plan-9", decision: "cover" }), item({ key: "event-2" }), item({ key: "plan-1", change: { cancelled: false, moved: true, previousStartAt: null } }), item({ key: "event-0", startAt: "2026-12-10T00:00:00.000Z" })].sort(comparePlanned);
    expect(sorted.map((row) => row.key)).toEqual(["event-0", "plan-1", "event-2", "plan-9"]);
  });

  it("parses event and plan keys only", () => {
    expect(parsePlanKey("event-12")).toEqual({ kind: "event", id: 12 });
    expect(parsePlanKey("plan-4")).toEqual({ kind: "plan", id: 4 });
    for (const bad of ["task-1", "plan-0", "plan-x", "event-1;drop", "", null]) expect(parsePlanKey(bad)).toBeNull();
  });
});

describe("iCalendar feed", () => {
  const now = new Date("2026-12-07T15:00:00Z");
  const options = { name: "Byline: my newsroom work", timeZone: "America/New_York", now, host: "newsroom.example.test" };

  it("escapes text and folds long lines at 75 octets without splitting characters", () => {
    expect(escapeText("Pep rally; gym, 2\\3\nbring passes")).toBe("Pep rally\\; gym\\, 2\\\\3\\nbring passes");
    const folded = foldLine(`SUMMARY:${"é".repeat(60)}`);
    for (const line of folded.split("\r\n")) expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    expect(folded.split("\r\n").map((line, index) => (index ? line.slice(1) : line)).join("")).toBe(`SUMMARY:${"é".repeat(60)}`);
  });

  it("writes all-day entries with an exclusive end and timed entries in UTC, with a short block when there is no end", () => {
    const body = icalendar([
      { uid: "task-1", title: "Due: Order passes", start: "2026-12-09", end: null, allDay: true },
      { uid: "appointment-2", title: "Interview", start: "2026-12-10T19:30:00.000Z", end: null, allDay: false },
      { uid: "event-plan-3", title: "Covering: Fair", start: "2026-12-16T14:00:00.000Z", end: "2026-12-16T16:00:00.000Z", allDay: false, cancelled: true }
    ], options);
    expect(body).toContain("DTSTART;VALUE=DATE:20261209\r\nDTEND;VALUE=DATE:20261210");
    expect(body).toContain("DTSTART:20261210T193000Z\r\nDTEND:20261210T200000Z");
    expect(body).toContain("UID:event-plan-3@newsroom.example.test");
    expect(body).toMatch(/SUMMARY:Covering: Fair\r\nSTATUS:CANCELLED/);
    expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(body.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(body).not.toMatch(/LOCATION|DESCRIPTION|URL|ATTENDEE/);
  });
});
