import { describe, expect, it } from "vitest";
import { homeNewsroomDesk } from "../src/assignments/home";
import {
  awaitingAcknowledgment,
  compareAssignments,
  dueDay,
  groupAssignments,
  inView,
  isDueThisWeek,
  isOverdue,
  matchesFilters,
  NO_ACTIONS,
  nextAction,
  parseAssignmentId,
  selectAssignments,
  sharedActions,
  viewCounts,
  EMPTY_FILTERS,
  type Assignment,
  type AssignmentsPayload,
  type Clock
} from "../src/assignments/model";
import { notificationPath } from "../src/domain/notifications";

// Tuesday 2026-12-08, 10:00 in New York.
const clock: Clock = { now: new Date("2026-12-08T15:00:00Z"), timeZone: "America/New_York" };
const ME = 1;
const ALEX = 2;
const me = { id: ME, name: "Me", avatarUrl: null };
const alex = { id: ALEX, name: "Alex", avatarUrl: null };

function row(patch: Partial<Assignment> & Pick<Assignment, "id">): Assignment {
  const [source, record] = patch.id.split("-");
  return {
    source: (source as Assignment["source"]) ?? "task",
    kind: "task",
    recordId: Number(record),
    title: patch.id,
    typeLabel: "Task",
    statusLabel: "Open",
    state: "todo",
    assignees: [],
    acknowledgedIds: [],
    blockedReason: null,
    due: null,
    priority: "normal",
    story: null,
    projects: [],
    section: null,
    path: `/assignments?item=${patch.id}`,
    unscheduled: false,
    updatedAt: null,
    completedAt: null,
    can: NO_ACTIONS,
    ...patch
  };
}

describe("due dates in newsroom time", () => {
  it("reads a calendar day as itself and an instant in the newsroom zone", () => {
    expect(dueDay("2026-12-09", clock.timeZone)).toBe("2026-12-09");
    // 03:00 UTC on the 9th is still the 8th in New York.
    expect(dueDay("2026-12-09T03:00:00Z", clock.timeZone)).toBe("2026-12-08");
    expect(dueDay(null, clock.timeZone)).toBeNull();
    expect(dueDay("not a date", clock.timeZone)).toBeNull();
  });

  it("is overdue only before today, only while open, and never while waiting on a review", () => {
    expect(isOverdue(row({ id: "task-1", due: "2026-12-07" }), clock)).toBe(true);
    expect(isOverdue(row({ id: "task-2", due: "2026-12-08" }), clock)).toBe(false);
    expect(isOverdue(row({ id: "task-3", due: "2026-12-07", state: "done" }), clock)).toBe(false);
    expect(isOverdue(row({ id: "task-4", due: "2026-12-07", state: "awaiting-review" }), clock)).toBe(false);
    expect(isOverdue(row({ id: "task-5", due: "2026-12-07", state: "blocked" }), clock)).toBe(true);
  });

  it("counts a rolling week from today", () => {
    expect(isDueThisWeek(row({ id: "task-1", due: "2026-12-08" }), clock)).toBe(true);
    expect(isDueThisWeek(row({ id: "task-2", due: "2026-12-14" }), clock)).toBe(true);
    expect(isDueThisWeek(row({ id: "task-3", due: "2026-12-15" }), clock)).toBe(false);
    expect(isDueThisWeek(row({ id: "task-4", due: "2026-12-07" }), clock)).toBe(false);
  });
});

describe("views", () => {
  const items = [
    row({ id: "task-1", assignees: [me], due: "2026-12-01" }),
    row({ id: "task-2", assignees: [alex], state: "blocked", blockedReason: "Waiting on the AD" }),
    row({ id: "production-3", kind: "media", assignees: [], due: "2026-12-10" }),
    row({ id: "story-4", kind: "story", assignees: [me, alex], state: "awaiting-review" }),
    row({ id: "task-5", assignees: [me], state: "done", completedAt: "2026-12-07T12:00:00Z" })
  ];

  it("puts each row in the views that describe it", () => {
    const ids = (view: Parameters<typeof inView>[1]) => items.filter((item) => inView(item, view, ME, clock)).map((item) => item.id);
    expect(ids("mine")).toEqual(["task-1", "story-4"]);
    expect(ids("all")).toEqual(["task-1", "task-2", "production-3", "story-4"]);
    expect(ids("unassigned")).toEqual(["production-3"]);
    expect(ids("overdue")).toEqual(["task-1"]);
    expect(ids("week")).toEqual(["production-3"]);
    expect(ids("blocked")).toEqual(["task-2"]);
    expect(ids("review")).toEqual(["story-4"]);
    expect(ids("completed")).toEqual(["task-5"]);
  });

  it("counts every view after the same filters", () => {
    const counts = viewCounts(items, { ...EMPTY_FILTERS, person: ALEX }, ME, clock);
    expect(counts).toMatchObject({ mine: 1, all: 2, blocked: 1, review: 1, unassigned: 0, completed: 0 });
  });

  it("filters by person, type, project, section and every word of the search", () => {
    const tagged = row({ id: "task-9", title: "Book the gym", assignees: [alex], projects: [{ id: 7, name: "Pageant coverage" }], section: { id: 3, name: "Sports" } });
    expect(matchesFilters(tagged, { ...EMPTY_FILTERS, project: 7, section: 3, person: ALEX, kind: "task" })).toBe(true);
    expect(matchesFilters(tagged, { ...EMPTY_FILTERS, project: 8 })).toBe(false);
    expect(matchesFilters(tagged, { ...EMPTY_FILTERS, kind: "media" })).toBe(false);
    expect(matchesFilters(tagged, { ...EMPTY_FILTERS, q: "gym pageant" })).toBe(true);
    expect(matchesFilters(tagged, { ...EMPTY_FILTERS, q: "gym band" })).toBe(false);
  });
});

describe("ordering and grouping", () => {
  it("puts overdue first, then by day, urgency and state, completed newest first", () => {
    const list = [
      row({ id: "task-1", due: "2026-12-12" }),
      row({ id: "task-2", due: "2026-12-12", priority: "urgent" }),
      row({ id: "task-3", due: "2026-12-02" }),
      row({ id: "task-4" }),
      row({ id: "task-5", state: "done", completedAt: "2026-12-01T00:00:00Z" }),
      row({ id: "task-6", state: "done", completedAt: "2026-12-05T00:00:00Z" })
    ];
    expect([...list].sort((a, b) => compareAssignments(a, b, clock)).map((item) => item.id)).toEqual(["task-3", "task-2", "task-1", "task-4", "task-6", "task-5"]);
  });

  it("groups by due bucket in calendar order and lists shared work under each person", () => {
    const list = [
      row({ id: "task-1", due: "2026-12-30", assignees: [me, alex] }),
      row({ id: "task-2", due: "2026-12-09" }),
      row({ id: "task-3", due: "2026-12-01" }),
      row({ id: "task-4" })
    ];
    expect(groupAssignments(list, "due", clock).map((group) => group.label)).toEqual(["Overdue", "Tomorrow", "Later", "No date"]);
    const people = groupAssignments(list, "person", clock);
    expect(people.map((group) => group.label)).toEqual(["Alex", "Me", "No one"]);
    expect(people.find((group) => group.label === "Me")!.items.map((item) => item.id)).toEqual(["task-1"]);
    expect(groupAssignments([], "due", clock)).toEqual([]);
  });

  it("selects a view's rows already ordered", () => {
    const list = [row({ id: "task-1", assignees: [me], due: "2026-12-20" }), row({ id: "task-2", assignees: [me], due: "2026-12-09" })];
    expect(selectAssignments(list, "mine", EMPTY_FILTERS, ME, clock).map((item) => item.id)).toEqual(["task-2", "task-1"]);
  });
});

describe("acknowledgment and next actions", () => {
  it("asks only an assignee who has not acknowledged open work that supports it", () => {
    expect(awaitingAcknowledgment(row({ id: "task-1", assignees: [me], acknowledgedIds: [] }), ME)).toBe(true);
    expect(awaitingAcknowledgment(row({ id: "task-1", assignees: [me], acknowledgedIds: [ME] }), ME)).toBe(false);
    expect(awaitingAcknowledgment(row({ id: "task-1", assignees: [alex], acknowledgedIds: [] }), ME)).toBe(false);
    expect(awaitingAcknowledgment(row({ id: "story-1", assignees: [me], acknowledgedIds: null }), ME)).toBe(false);
    expect(awaitingAcknowledgment(row({ id: "task-1", assignees: [me], acknowledgedIds: [], state: "done" }), ME)).toBe(false);
  });

  it("names one next step", () => {
    expect(nextAction(row({ id: "task-1" }), ME, clock)).toBe("Assign someone");
    expect(nextAction(row({ id: "task-1", assignees: [me] }), ME, clock)).toBe("Acknowledge");
    expect(nextAction(row({ id: "task-1", assignees: [me], state: "blocked" }), ME, clock)).toBe("Unblock or tell your editor");
    expect(nextAction(row({ id: "appointment-1", assignees: [me], acknowledgedIds: [ME], unscheduled: true }), ME, clock)).toBe("Schedule it");
    expect(nextAction(row({ id: "production-1", assignees: [alex], state: "awaiting-review" }), ME, clock)).toBe("Choose photos");
    expect(nextAction(row({ id: "task-1", assignees: [me], acknowledgedIds: [ME], due: "2026-12-01" }), ME, clock)).toBe("Finish or ask for more time");
    expect(nextAction(row({ id: "task-1", assignees: [me], state: "done" }), ME, clock)).toBeNull();
  });

  it("offers a bulk action only when every selected row allows it", () => {
    const can = { ...NO_ACTIONS, complete: true, acknowledge: true };
    expect(sharedActions([row({ id: "task-1", can }), row({ id: "task-2", can: { ...can, acknowledge: false } })])).toMatchObject({ complete: true, acknowledge: false });
    expect(sharedActions([])).toEqual(NO_ACTIONS);
  });

  it("parses only known, positive ids", () => {
    expect(parseAssignmentId("task-12")).toEqual({ source: "task", recordId: 12 });
    expect(parseAssignmentId("production-3")).toEqual({ source: "production", recordId: 3 });
    expect(parseAssignmentId("users-1")).toBeNull();
    expect(parseAssignmentId("task-0")).toBeNull();
    expect(parseAssignmentId("task-1;drop")).toBeNull();
    expect(parseAssignmentId(12)).toBeNull();
  });
});

describe("Home's newsroom block", () => {
  it("lists the most urgent few of each list, linked into Assignments", () => {
    const payload: AssignmentsPayload = {
      generatedAt: clock.now.toISOString(), timezone: clock.timeZone, viewer: { id: ME, name: "Me", editor: true }, people: [], projects: [], sections: [], completedDays: 30, errors: [],
      assignments: [
        ...Array.from({ length: 6 }, (_, index) => row({ id: `task-${index + 1}`, assignees: [alex], due: `2026-12-0${index + 1}` })),
        row({ id: "production-7", kind: "media", typeLabel: "Photo", story: { id: 4, name: "Band finals" } }),
        row({ id: "task-8", assignees: [alex], state: "blocked", blockedReason: "Gym is booked" })
      ]
    };
    const desk = homeNewsroomDesk(payload, "/admin");
    expect(desk.lists.overdue.count).toBe(6);
    expect(desk.lists.overdue.items.map((item) => item.id)).toEqual(["task-1", "task-2", "task-3", "task-4"]);
    expect(desk.lists.overdue.href).toBe("/admin/assignments?view=overdue");
    expect(desk.lists.unassigned.items[0]).toMatchObject({ id: "production-7", detail: "Photo · Band finals", href: "/admin/assignments?view=all&item=production-7" });
    expect(desk.lists.blocked.items[0]).toMatchObject({ detail: "Task · Gym is booked", urgent: true });
    expect(desk.lists.review.count).toBe(0);
  });
});

describe("where a notification opens", () => {
  it("opens its Story when it has one, a newsroom task in Assignments, and other kinds at their desk", () => {
    expect(notificationPath("taskAssignments", 5, { taskId: 9 })).toBe("/collections/stories/5");
    expect(notificationPath("taskAssignments", null, { taskId: 9 })).toBe("/assignments?item=task-9");
    expect(notificationPath("highPriorityTasks", null, { taskId: "9" })).toBe("/assignments?item=task-9");
    expect(notificationPath("taskAssignments", null, {})).toBe("/assignments");
    expect(notificationPath("distributionFailures", null, null)).toBe("/distribution");
    expect(notificationPath("storyReturned", null, null)).toBeNull();
    expect(notificationPath("distributionApproval", 3, { tab: "history", distribution: 4 })).toBe("/collections/stories/3?tab=history&distribution=4");
  });
});
