import { describe, expect, it } from "vitest";
import {
  activityByDay,
  activityPlainText,
  activityQuery,
  activitySentence,
  contributionLevel,
  contributionWeeks,
  dayHeading,
  groupActivity,
  type ActivityEntry
} from "../../src/activity/activity-model";

const gibson = { id: 1, name: "Gibson Bell", avatarUrl: null, href: "/admin/staff/1", active: true };
const maya = { id: 2, name: "Maya Ortiz", avatarUrl: null, href: "/admin/staff/2", active: true };
const story = { kind: "story" as const, id: 7, label: "Budget vote", href: "/admin/collections/stories/7" };
const chatgpt = { id: "chatgpt", name: "ChatGPT", icon: "chatgpt" as const };

let next = 100;
const entry = (patch: Partial<ActivityEntry>): ActivityEntry => ({
  id: `a:${next++}`, action: "story-edited", category: "stories", text: "updated {subject}", plural: "made {count} edits to {subject}",
  occurredAt: "2026-12-07T15:00:00.000Z", actor: gibson, attribution: { origin: "direct", application: null }, subject: story, ...patch
});

describe("activity grouping", () => {
  it("groups a burst of the same edit by the same person on the same story, newest first", () => {
    const groups = groupActivity([
      entry({ occurredAt: "2026-12-07T15:30:00.000Z" }),
      entry({ occurredAt: "2026-12-07T15:10:00.000Z" }),
      entry({ occurredAt: "2026-12-07T14:50:00.000Z" })
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.count).toBe(3);
    expect(activityPlainText(groups[0]!)).toBe("Gibson Bell made 3 edits to Budget vote");
  });

  it("never merges different people, different apps, other actions or gaps over 45 minutes", () => {
    const groups = groupActivity([
      entry({ occurredAt: "2026-12-07T15:30:00.000Z" }),
      entry({ occurredAt: "2026-12-07T15:20:00.000Z", actor: maya }),
      entry({ occurredAt: "2026-12-07T15:10:00.000Z", actor: maya, attribution: { origin: "integration", application: chatgpt } }),
      entry({ occurredAt: "2026-12-07T15:05:00.000Z", actor: maya, action: "story-published", text: "published {subject}", plural: null }),
      entry({ occurredAt: "2026-12-07T15:00:00.000Z", actor: maya, action: "story-published", text: "published {subject}", plural: null }),
      entry({ occurredAt: "2026-12-07T12:00:00.000Z", actor: maya })
    ]);
    expect(groups.map((group) => group.count)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it("keeps historical provenance separate and does not name an unrecorded actor", () => {
    const revised = { action: "legacy-story-revised", attribution: { origin: "unknown" as const, application: null } };
    const groups = groupActivity([
      entry({ ...revised, historical: { source: "ionos_wp", evidence: "revision" } }),
      entry({ ...revised, historical: { source: "bell_wp", evidence: "revision" } }),
      entry({ ...revised, historical: { source: "bell_wp", evidence: "revision" } }),
      entry({ ...revised, historical: { source: "bell_wp", evidence: "unattributed" }, actor: null })
    ]);
    expect(groups.map(group => group.count)).toEqual([1, 2, 1]);
    expect(activityPlainText(groups[2]!)).toBe("Unknown actor updated Budget vote");
  });

  it("reads a bulk upload as one row with a count, not one of the files", () => {
    const upload = (id: number, image: boolean) => entry({ action: "media-uploaded", category: "media", text: "uploaded {subject}", plural: "uploaded {count} {things}", subject: { kind: "media", id, label: image ? "a photo" : "a file", href: null, image } });
    const [photos] = groupActivity([upload(1, true), upload(2, true), upload(3, true)]);
    expect(activityPlainText(photos!)).toBe("Gibson Bell uploaded 3 photos");
    const [files] = groupActivity([upload(4, true), upload(5, false)]);
    expect(activityPlainText(files!)).toBe("Gibson Bell uploaded 2 files");
  });

  it("splits a sentence so the record can be a link, and names nobody it shouldn't", () => {
    const [group] = groupActivity([entry({ action: "review-submitted", text: "submitted {subject} for review", plural: null })]);
    expect(activitySentence(group!)).toEqual([{ kind: "text", text: "submitted " }, { kind: "subject", subject: story }, { kind: "text", text: " for review" }]);
    const [unknown] = groupActivity([entry({ actor: null, attribution: { origin: "unknown", application: null } })]);
    expect(activityPlainText(unknown!)).toBe("A staff member updated Budget vote");
    const [system] = groupActivity([entry({ actor: null, action: "story-published", text: "published {subject}", attribution: { origin: "system", application: null, onBehalfOf: gibson } })]);
    expect(activityPlainText(system!)).toBe("Byline published Budget vote");
  });
});

describe("activity dates", () => {
  const now = new Date("2026-12-07T18:00:00.000Z");
  it("heads days in the newsroom's time zone", () => {
    expect(dayHeading("2026-12-07", "America/Chicago", now)).toBe("Today");
    expect(dayHeading("2026-12-06", "America/Chicago", now)).toBe("Yesterday");
    expect(dayHeading("2026-12-03", "America/Chicago", now)).toMatch(/Thursday/);
    expect(dayHeading("2025-11-02", "America/Chicago", now)).toMatch(/2025/);
  });

  it("splits by local day, so a late-evening entry stays on its own day", () => {
    const groups = groupActivity([
      entry({ occurredAt: "2026-12-07T05:30:00.000Z", actor: maya }), // Dec 6, 11:30 PM in Chicago
      entry({ occurredAt: "2026-12-07T06:30:00.000Z" })
    ].reverse());
    expect(activityByDay(groups, "America/Chicago").map((day) => day.day)).toEqual(["2026-12-07", "2026-12-06"]);
  });
});

describe("activity query", () => {
  it("writes only the filters that are set", () => {
    expect(activityQuery({ scope: "newsroom", person: null })).toBe("");
    expect(activityQuery({ scope: "mine", person: 4, category: "media", from: "2026-12-01" }, "abc", 25)).toBe("?scope=mine&person=4&category=media&from=2026-12-01&cursor=abc&limit=25");
  });
});

describe("contribution calendar", () => {
  it("lays out whole Sunday-first weeks and leaves days outside the window empty", () => {
    const weeks = contributionWeeks({ start: "2026-12-02", end: "2026-12-08", days: [{ day: "2026-12-04", count: 3, categories: { stories: 3 } }], totals: { stories: 3 }, partial: false });
    expect(weeks).toHaveLength(2);
    expect(weeks[0]!.slice(0, 3)).toEqual([null, null, null]);
    expect(weeks[0]![5]).toMatchObject({ day: "2026-12-04", count: 3 });
    expect(weeks[1]![2]).toMatchObject({ day: "2026-12-08", count: 0 });
    expect(weeks[1]![3]).toBeNull();
  });

  it("shades against the person's own busiest day only", () => {
    expect([0, 1, 3, 6, 8].map((count) => contributionLevel(count, 8))).toEqual([0, 1, 2, 3, 4]);
    expect(contributionLevel(5, 0)).toBe(0);
  });
});
