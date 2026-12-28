import { describe, expect, it } from "vitest";
import { otherContributors } from "../../src/story-context/StoryPlan";
import { storyTodos, withTodoDone } from "../../src/story-context/todo-model";

const assignment = (type: string, assignee: { id: number; name: string } | null = null) => ({ type, assignee }) as never;

describe("Plan's brief", () => {
  it("names everyone else working on the Story once, never its writers or editor", () => {
    const data = {
      story: { authors: [{ id: 1, name: "Ana Ruiz" }], editor: { id: 2, name: "Ed Itor" } },
      contributors: { contributors: [] },
      mediaAssignments: [assignment("photo", { id: 3, name: "Maya Torres" }), assignment("graphic", { id: 1, name: "Ana Ruiz" })],
      tasks: [{ state: "open", assignee: { id: 4, name: "Jordan Lee" } }, { state: "completed", assignee: { id: 5, name: "Done Person" } }, { state: "open", assignee: { id: 3, name: "Maya Torres" } }],
      appointments: [{ assignees: [{ id: 2, name: "Ed Itor" }, { id: 6, name: "Sam Park" }] }]
    } as never;
    expect(otherContributors(data)).toEqual(["Maya Torres", "Jordan Lee", "Sam Park"]);
  });
});

describe("Plan's to-do list", () => {
  const timezone = "America/New_York";
  const now = new Date("2026-11-10T17:00:00Z");
  const data = {
    tasks: [
      { id: 1, order: 0, title: "Confirm the vendor", state: "open", dueAt: null, assignee: null },
      { id: 2, order: 1, title: "Call the district", state: "open", dueAt: "2026-11-09T22:00:00Z", assignee: { id: 4, name: "Jordan Lee" } },
      { id: 3, order: 2, title: "Read the minutes", state: "completed", dueAt: null, assignee: null }
    ],
    mediaAssignments: [
      { id: 7, order: 0, title: "Lunch line photo", type: "photo", status: "assigned", dueAt: "2026-11-12T22:00:00Z", assignee: { id: 3, name: "Maya Torres" } },
      { id: 8, order: 1, title: "Chart", type: "graphic", status: "selected", dueAt: null, assignee: null }
    ],
    appointments: [
      { id: "a1", title: "Principal interview", kind: "interview", status: "planned", startAt: "2026-11-11T15:00:00Z", endAt: null, windowStart: null, windowEnd: null, assignees: [] },
      { id: "a2", title: "Called off", kind: "interview", status: "cancelled", startAt: null, endAt: null, windowStart: null, windowEnd: null, assignees: [] }
    ]
  } as never;

  it("puts tasks, media and interviews in one list, soonest first and undated last", () => {
    const { open, done } = storyTodos(data, timezone, now);
    expect(open.map((item) => item.key)).toEqual(["task:2", "appointment:a1", "media:7", "task:1"]);
    expect(open.map((item) => item.late)).toEqual([true, false, false, false]);
    // A picked photo is finished; a cancelled interview is in neither list.
    expect(done.map((item) => item.key)).toEqual(["task:3", "media:8"]);
  });

  it("checks an item off on its own record and reopens it", () => {
    for (const key of ["task:2", "appointment:a1", "media:7"]) {
      const item = storyTodos(data, timezone, now).open.find((entry) => entry.key === key)!;
      const checked = withTodoDone(data as never, item, true);
      const after = storyTodos(checked, timezone, now);
      expect(after.done.map((entry) => entry.key)).toContain(key);
      expect(storyTodos(withTodoDone(checked, after.done.find((entry) => entry.key === key)!, false), timezone, now).open.map((entry) => entry.key)).toContain(key);
    }
  });
});
