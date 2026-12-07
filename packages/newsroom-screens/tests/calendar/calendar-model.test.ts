import { describe, expect, it } from "vitest";
import {
  CALENDAR_CATEGORY_FILTERS,
  DEFAULT_CALENDAR_FILTERS,
  filterCalendarEvents,
  mergeCalendarEvents,
  needsSchedulingItems,
  scheduleCalendarEvents,
  scheduleCoversVisible,
  normalizeCalendarFilters,
  scheduleRangeFor,
  type CalendarLinks
} from "../../src/calendar/calendar-model";
import { monthCalendarDays, planningCalendarEvents, reportingSummaryLine, weekCalendarDays, type PlanningStory } from "../../src/planning/planning-model";
import type { ScheduleAppointment, ScheduleResponse } from "../../src/workspace/workspace-types";

const timezone = "America/New_York";
/** A host's links, as any host builds them: here, a newsroom's Story screen with `?appointment=`. */
const links: CalendarLinks = { story: (storyId, appointmentId) => `/admin/collections/stories/${storyId}${appointmentId ? `?appointment=${appointmentId}` : ""}` };

function appointment(patch: Partial<ScheduleAppointment> = {}): ScheduleAppointment {
  return {
    id: "appt-1",
    title: "Interview Mrs. Hamby",
    kind: "interview",
    status: "confirmed",
    scheduleMode: "exact",
    windowStart: null,
    windowEnd: null,
    startAt: "2026-10-27T14:15:00Z",
    endAt: "2026-10-27T14:35:00Z",
    assigneeIds: [7],
    assignees: [{ id: 7, name: "Riley Reporter" }],
    sourceId: null,
    sourceLabel: null,
    location: "Room 12",
    storyId: 41,
    storyTitle: "Cafeteria changes",
    ...patch
  };
}

function schedule(patch: Partial<ScheduleResponse> = {}): ScheduleResponse {
  return { timezone, from: "2026-10-20", to: "2026-11-20", appointments: [], needsScheduling: [], mediaDeadlines: [], taskDeadlines: [], ...patch };
}

function story(patch: Partial<PlanningStory> = {}): PlanningStory {
  return {
    id: 41,
    title: "Cafeteria changes",
    editUrl: "/wp-admin/post.php?post=41&action=edit",
    authors: [],
    writer: null,
    editor: null,
    workflow: { id: "writing", label: "Writing", group: "main", selectable: true },
    publicationState: { id: "scheduled", label: "Scheduled", isPublished: false, isScheduled: true, scheduledAt: "2026-11-03T15:00:00Z", publishedAt: null },
    deadline: "2026-10-30",
    plannedPublication: "2026-11-02",
    modifiedAt: null,
    visual: { type: "photo", status: "needed" },
    openTaskCount: 0,
    featuredImage: null,
    ...patch
  };
}

describe("appointments on the calendar", () => {
  it("shows an exact appointment on its site-local day with a time, and links to its scheduling dialog", () => {
    const [event] = scheduleCalendarEvents(schedule({ appointments: [appointment()] }), links);
    expect(event).toMatchObject({ type: "appointment", date: "2026-10-27", title: "Interview Mrs. Hamby", label: "Appointment", storyId: 41 });
    expect(event.timeLabel).toMatch(/^10:15\sAM$/);
    expect(event.href).toBe("/admin/collections/stories/41?appointment=appt-1");
    expect(event.tooltip).toContain("Story: Cafeteria changes");
    expect(event.tooltip).toContain("With: Riley Reporter");
    expect(event.tooltip).toContain("Location: Room 12");
  });

  it("uses the site day, not the UTC day, for an evening appointment", () => {
    // 02:30 UTC on Oct 28 is 10:30 PM on Oct 27 in New York.
    const [event] = scheduleCalendarEvents(schedule({ appointments: [appointment({ startAt: "2026-10-28T02:30:00Z", endAt: "2026-10-28T03:00:00Z" })] }), links);
    expect(event.date).toBe("2026-10-27");
    expect(event.timeLabel).toMatch(/^10:30\sPM$/);
  });

  it("never puts a target window in a day cell: windows and unscheduled items go to Needs scheduling", () => {
    const window = appointment({ id: "w", title: "Coach interview", scheduleMode: "window", windowStart: "2026-10-26", windowEnd: "2026-10-30", startAt: null, endAt: null, status: "planned" });
    const undated = appointment({ id: "u", title: "Photo with principal", scheduleMode: "unscheduled", windowStart: null, windowEnd: null, startAt: null, endAt: null, status: "planned", assignees: [], assigneeIds: [] });
    const feed = schedule({ needsScheduling: [undated, window] });

    expect(scheduleCalendarEvents(feed, links)).toEqual([]);
    const items = needsSchedulingItems(feed, links);
    // Dated windows first, "someday" last.
    expect(items.map((item) => [item.title, item.target])).toEqual([
      ["Coach interview", "Target: Oct 26–30"],
      ["Photo with principal", "No target date"]
    ]);
    expect(items.every((item) => !/\d:\d\d|AM|PM/.test(item.target))).toBe(true);
    expect(items[0].href).toBe("/admin/collections/stories/41?appointment=w");
  });

  it("defends against an exact appointment with no instant, and cancelled ones", () => {
    const events = scheduleCalendarEvents(schedule({ appointments: [appointment({ startAt: null }), appointment({ id: "x", status: "cancelled" })] }), links);
    expect(events).toEqual([]);
  });

  it("marks a completed appointment but still shows it", () => {
    const [event] = scheduleCalendarEvents(schedule({ appointments: [appointment({ status: "completed" })] }), links);
    expect(event.completed).toBe(true);
  });
});

describe("story-derived events stay distinct", () => {
  it("keeps deadline, planned publication and the scheduled publication as three events, never merged", () => {
    const events = planningCalendarEvents([story({ plannedPublication: "2026-11-03", deadline: "2026-11-03" })], timezone);
    expect(events.map((event) => [event.type, event.label, event.date])).toEqual([
      ["deadline", "Deadline", "2026-11-03"],
      ["planned", "Planned publication", "2026-11-03"],
      ["scheduled", "Scheduled publication", "2026-11-03"]
    ]);
    expect(new Set(events.map((event) => event.id)).size).toBe(3);
  });

  it("reads publication timestamps in the newsroom timezone when it is known", () => {
    // 01:00 UTC on Nov 3 is 9 PM on Nov 2 in New York (EST starts Nov 1).
    const events = planningCalendarEvents([story({ publicationState: { id: "scheduled", label: "Scheduled", isPublished: false, isScheduled: true, scheduledAt: "2026-11-03T01:00:00Z", publishedAt: null } })], timezone);
    expect(events.find((event) => event.type === "scheduled")?.date).toBe("2026-11-02");
  });
});

describe("production and task deadlines", () => {
  const feed = schedule({
    mediaDeadlines: [
      { id: "m1", storyId: 41, storyTitle: "Cafeteria changes", title: "Cafeteria photos", type: "photo", status: "assigned", dueAt: "2026-10-30T03:00:00Z", assignee: { id: 9, name: "Pat Photog" } }
    ],
    taskDeadlines: [{ id: 5, storyId: null, storyTitle: "", title: "Order press passes", dueAt: "2026-10-29", assignee: { id: 7, name: "Riley Reporter" } }]
  });

  it("emits a Production due event on the newsroom-local day", () => {
    const events = scheduleCalendarEvents(feed, links);
    const media = events.find((event) => event.type === "media")!;
    // 03:00 UTC on Oct 30 is 11 PM on Oct 29 in New York.
    expect(media).toMatchObject({ date: "2026-10-29", title: "Cafeteria photos due", label: "Production due", assigneeIds: [9] });
    expect(media.href).toBe("/admin/collections/stories/41");
    const task = events.find((event) => event.type === "task")!;
    expect(task).toMatchObject({ date: "2026-10-29", label: "Task due", storyId: 0 });
    expect(task.href).toBeUndefined();
  });
});

describe("filters and My schedule", () => {
  const feed = schedule({
    appointments: [appointment(), appointment({ id: "other", title: "Budget meeting", assigneeIds: [8], assignees: [{ id: 8, name: "Sam" }], startAt: "2026-10-27T18:00:00Z" })],
    mediaDeadlines: [{ id: "m1", storyId: 41, storyTitle: "Cafeteria changes", title: "Cafeteria photos", type: "photo", status: "assigned", dueAt: "2026-10-30", assignee: { id: 9, name: "Pat" } }],
    taskDeadlines: [{ id: 5, storyId: 41, storyTitle: "Cafeteria changes", title: "Write cutlines", dueAt: "2026-10-29", assignee: { id: 7, name: "Riley" } }]
  });
  const all = [...planningCalendarEvents([story()], timezone), ...scheduleCalendarEvents(feed, links)];
  const types = (events: ReturnType<typeof filterCalendarEvents>) => events.map((event) => event.type);

  it("defaults to appointments, deadlines, production, publication, school events, coverage and meetings, with tasks and distribution off", () => {
    expect(DEFAULT_CALENDAR_FILTERS).toEqual({ appointments: true, deadlines: true, production: true, plannedPublication: true, publication: true, mine: false, tasks: false, schoolEvents: true, coverage: true, distribution: false, meetings: true });
    const visible = filterCalendarEvents(all, DEFAULT_CALENDAR_FILTERS, 7);
    expect(new Set(types(visible))).toEqual(new Set(["appointment", "deadline", "media", "planned", "scheduled"]));
  });

  it("toggles each category independently", () => {
    expect(new Set(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, appointments: false }, 7)))).not.toContain("appointment");
    expect(new Set(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, plannedPublication: false }, 7)))).toEqual(new Set(["appointment", "deadline", "media", "scheduled"]));
    // Actual publication is its own toggle, apart from the planned publication target.
    expect(new Set(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, publication: false }, 7)))).toEqual(new Set(["appointment", "deadline", "media", "planned"]));
    expect(new Set(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, production: false }, 7)))).not.toContain("media");
    expect(new Set(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, deadlines: false }, 7)))).not.toContain("deadline");
    expect(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, tasks: true }, 7))).toContain("task");
  });

  it("limits appointments, production and tasks to the signed-in user under My schedule, but not story dates", () => {
    const mine = filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, mine: true, tasks: true }, 7);
    expect(mine.filter((event) => event.type === "appointment").map((event) => event.id)).toEqual(["appointment-appt-1"]);
    expect(types(mine)).not.toContain("media");
    expect(types(mine)).toContain("task");
    expect(types(mine)).toContain("deadline");
    expect(types(mine)).toContain("planned");
    // With no identity, My schedule shows none of the assigned items rather than all of them.
    expect(types(filterCalendarEvents(all, { ...DEFAULT_CALENDAR_FILTERS, mine: true, tasks: true }, null))).not.toContain("appointment");
  });

  it("also limits Needs scheduling to the user's own", () => {
    const waiting = schedule({
      needsScheduling: [
        appointment({ id: "a", title: "Mine", scheduleMode: "window", windowStart: "2026-10-26", windowEnd: null, startAt: null, endAt: null, status: "planned" }),
        appointment({ id: "b", title: "Theirs", scheduleMode: "unscheduled", startAt: null, endAt: null, status: "planned", assigneeIds: [8], assignees: [{ id: 8, name: "Sam" }] })
      ]
    });
    expect(needsSchedulingItems(waiting, links, { mine: true, currentUserId: 7 }).map((item) => item.title)).toEqual(["Mine"]);
    expect(needsSchedulingItems(waiting, links).map((item) => item.title)).toEqual(["Mine", "Theirs"]);
  });
});

describe("ordering inside a day", () => {
  it("lists all-day events first, then timed events in time order", () => {
    const feed = schedule({
      appointments: [
        appointment({ id: "late", title: "Evening game", startAt: "2026-10-27T23:00:00Z" }),
        appointment({ id: "early", title: "Morning interview", startAt: "2026-10-27T13:00:00Z" })
      ],
      mediaDeadlines: [{ id: "m", storyId: 41, storyTitle: "Cafeteria changes", title: "Photos", type: "photo", status: "assigned", dueAt: "2026-10-27", assignee: null }]
    });
    const merged = mergeCalendarEvents(planningCalendarEvents([story({ deadline: "2026-10-27" })], timezone), scheduleCalendarEvents(feed, links), DEFAULT_CALENDAR_FILTERS, 7)
      .filter((event) => event.date === "2026-10-27");
    expect(merged.map((event) => event.type)).toEqual(["deadline", "media", "appointment", "appointment"]);
    expect(merged.slice(2).map((event) => event.title)).toEqual(["Morning interview", "Evening game"]);
  });
});

describe("schedule feed range", () => {
  it("pads the visible days by a week either side", () => {
    const week = weekCalendarDays(new Date(2026, 9, 21, 12));
    expect(scheduleRangeFor(week)).toEqual({ from: "2026-10-12", to: "2026-11-01" });
  });

  it("stays well inside the server's four-month limit for a month view", () => {
    const range = scheduleRangeFor(monthCalendarDays(new Date(2026, 9, 21, 12)))!;
    expect((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000).toBeLessThan(124);
  });

  it("refetches only when navigation leaves the loaded range, or tasks are newly requested", () => {
    const october = monthCalendarDays(new Date(2026, 9, 21, 12));
    const loaded = { ...scheduleRangeFor(october)!, includeTasks: false };
    expect(scheduleCoversVisible(null, october, false)).toBe(false);
    expect(scheduleCoversVisible(loaded, october, false)).toBe(true);
    expect(scheduleCoversVisible(loaded, weekCalendarDays(new Date(2026, 9, 14, 12)), false)).toBe(true);
    expect(scheduleCoversVisible(loaded, monthCalendarDays(new Date(2026, 10, 15, 12)), false)).toBe(false);
    expect(scheduleCoversVisible(loaded, october, true)).toBe(false);
    expect(scheduleCoversVisible({ ...loaded, includeTasks: true }, october, true)).toBe(true);
  });
});

describe("links", () => {
  it("lead each kind of item to the host's own screens", () => {
    const feed = schedule({ appointments: [appointment()], needsScheduling: [appointment({ id: "w", scheduleMode: "window", windowStart: "2026-10-26", startAt: null, endAt: null, status: "planned" })] });
    expect(scheduleCalendarEvents(feed, links)[0].href).toBe("/admin/collections/stories/41?appointment=appt-1");
    expect(needsSchedulingItems(feed, links)[0].href).toBe("/admin/collections/stories/41?appointment=w");
  });

  it("send a shared coverage interview to the host's collection screen, or to its story when the host has none", () => {
    const shared = appointment({ id: "i", collectionId: 3, interviewId: 9 });
    const withCollections: CalendarLinks = { ...links, collection: (collectionId, interviewId) => `/coverage/${collectionId}#interview-${interviewId}` };
    expect(scheduleCalendarEvents(schedule({ appointments: [shared] }), withCollections)[0].href).toBe("/coverage/3#interview-9");
    expect(scheduleCalendarEvents(schedule({ appointments: [shared] }), links)[0].href).toBe("/admin/collections/stories/41?appointment=i");
  });
});

describe("host-neutral vocabulary", () => {
  it("names categories for a newsroom, never for a CMS", () => {
    expect(CALENDAR_CATEGORY_FILTERS.map((item) => item.label)).toEqual(["Appointments", "Story deadlines", "Production", "Planned publication", "Publication", "Task due dates", "School events", "Coverage plans", "Distribution", "Meetings"]);
    const labels = planningCalendarEvents([story({ publicationState: { id: "published", label: "Published", isPublished: true, isScheduled: false, scheduledAt: "2026-11-03T15:00:00Z", publishedAt: "2026-11-04T15:00:00Z" } })], timezone).map((event) => event.label);
    expect(labels).toEqual(expect.arrayContaining(["Scheduled publication", "Published"]));
    expect(JSON.stringify([CALENDAR_CATEGORY_FILTERS, labels])).not.toMatch(/wordpress/i);
  });

  it("reads stored filters of any age as the current shape", () => {
    expect(normalizeCalendarFilters(null)).toEqual(DEFAULT_CALENDAR_FILTERS);
    // A key from an old host vocabulary is ignored, never mapped onto a different meaning.
    expect(normalizeCalendarFilters({ wordpress: false, tasks: true, mine: "yes" })).toEqual({ ...DEFAULT_CALENDAR_FILTERS, tasks: true });
  });
});

describe("reporting summary line", () => {
  const summary = { sources: 3, interviewed: 1, needsScheduling: 1, toSchedule: 0, nextAppointment: null };
  it("reads like the Quick View line", () => {
    expect(reportingSummaryLine(summary)).toBe("3 sources · 1 interviewed · 1 needs scheduling");
    expect(reportingSummaryLine({ ...summary, sources: 1, interviewed: 0, needsScheduling: 0 })).toBe("1 source");
  });
  it("is empty when nothing is tracked, and tolerates an absent summary", () => {
    expect(reportingSummaryLine({ ...summary, sources: 0, interviewed: 0, needsScheduling: 0 })).toBe("");
    expect(reportingSummaryLine(null)).toBe("");
    expect(reportingSummaryLine(undefined)).toBe("");
  });
});

describe("forward planning layers", () => {
  const types = (events: ReturnType<typeof filterCalendarEvents>) => events.map((event) => event.type);
  const planned = (over: Partial<NonNullable<ScheduleResponse["plannedEvents"]>[number]> = {}): NonNullable<ScheduleResponse["plannedEvents"]>[number] => ({
    key: "event-1", eventId: 1, planId: null, title: "Homecoming game", startAt: "2026-11-13T00:00:00.000Z", endAt: "2026-11-13T02:00:00.000Z", allDay: false, cancelled: false, private: false, decision: null, lead: null, changed: false, ...over
  });
  const feed = (plannedEvents: NonNullable<ScheduleResponse["plannedEvents"]>, distribution: NonNullable<ScheduleResponse["distribution"]> = []): ScheduleResponse =>
    ({ timezone, from: "2026-11-01", to: "2026-11-30", appointments: [], needsScheduling: [], mediaDeadlines: [], taskDeadlines: [], plannedEvents, distribution });
  const withPlans: CalendarLinks = { ...links, plan: (key) => `/admin/calendar?plan=${key}` };

  it("shows an unplanned event as a school event and a planned one as coverage, on the newsroom day", () => {
    const events = scheduleCalendarEvents(feed([planned(), planned({ key: "plan-4", eventId: 2, planId: 4, title: "Board meeting", decision: "cover", lead: { id: 7, name: "Caroline" } })]), withPlans, timezone);
    expect(events.map((event) => [event.type, event.title, event.date, event.href])).toEqual([
      ["event", "Homecoming game", "2026-11-12", "/admin/calendar?plan=event-1"],
      ["coverage", "Board meeting", "2026-11-12", "/admin/calendar?plan=plan-4"]
    ]);
    expect(events[1]!.assigneeIds).toEqual([7]);
    expect(events[1]!.tooltip).toContain("Covering");
  });

  it("shows meetings as their own layer, opens their sheet, and limits them to attendees under My schedule", () => {
    const withMeetings: CalendarLinks = { ...links, meeting: (id) => `/admin/calendar?meeting=${id}` };
    const schedule: ScheduleResponse = { ...feed([]), meetings: [
      { id: 3, title: "Weekly budget", startAt: "2026-11-10T22:00:00.000Z", endAt: "2026-11-10T23:00:00.000Z", status: "scheduled", attendeeIds: [7] },
      { id: 4, title: "Old budget", startAt: "2026-11-03T22:00:00.000Z", endAt: null, status: "cancelled", attendeeIds: [8] }
    ] };
    const events = scheduleCalendarEvents(schedule, withMeetings, timezone);
    expect(events.map((event) => [event.type, event.title, event.href, event.completed])).toEqual([
      ["meeting", "Weekly budget", "/admin/calendar?meeting=3", false],
      ["meeting", "Old budget (cancelled)", "/admin/calendar?meeting=4", true]
    ]);
    expect(types(filterCalendarEvents(events, { ...DEFAULT_CALENDAR_FILTERS, meetings: false }, 7))).toEqual([]);
    expect(filterCalendarEvents(events, { ...DEFAULT_CALENDAR_FILTERS, mine: true }, 7).map((event) => event.id)).toEqual(["meeting-3"]);
  });

  it("keeps an all-day event a date and marks cancelled events and skipped coverage closed", () => {
    const [allDay, cancelled, skipped] = scheduleCalendarEvents(feed([
      planned({ key: "event-2", allDay: true, startAt: "2026-11-20T05:00:00.000Z", endAt: null }),
      planned({ key: "event-3", cancelled: true }),
      planned({ key: "plan-5", planId: 5, decision: "skip" })
    ]), withPlans, timezone);
    expect(allDay!.timing).toEqual({ kind: "date", date: "2026-11-20" });
    expect(cancelled!.completed).toBe(true);
    expect(cancelled!.title).toBe("Homecoming game (cancelled)");
    expect(skipped!.completed).toBe(true);
  });

  it("toggles school events, coverage and distribution separately, and narrows coverage to its lead in My schedule", () => {
    const events = scheduleCalendarEvents(feed(
      [planned(), planned({ key: "plan-4", planId: 4, decision: "cover", lead: { id: 7, name: "Caroline" } }), planned({ key: "plan-5", planId: 5, decision: "cover", lead: { id: 8, name: "Jeremy" } })],
      [{ id: 3, storyId: 9, storyTitle: "Canteen", destination: "Instagram", state: "ready", at: "2026-11-14T15:00:00.000Z", scheduled: true, owner: { id: 7, name: "Caroline" } }]
    ), withPlans, timezone);
    expect(new Set(types(filterCalendarEvents(events, DEFAULT_CALENDAR_FILTERS, 7)))).toEqual(new Set(["event", "coverage"]));
    expect(types(filterCalendarEvents(events, { ...DEFAULT_CALENDAR_FILTERS, schoolEvents: false, coverage: false, distribution: true }, 7))).toEqual(["distribution"]);
    const mine = filterCalendarEvents(events, { ...DEFAULT_CALENDAR_FILTERS, distribution: true, mine: true }, 7);
    expect(mine.map((event) => event.id)).toEqual(["event-1", "plan-4", "distribution-3"]);
  });

  it("reads stored filters from before these layers with their defaults", () => {
    expect(normalizeCalendarFilters({ tasks: true, mine: true })).toMatchObject({ tasks: true, mine: true, schoolEvents: true, coverage: true, distribution: false });
  });
});
