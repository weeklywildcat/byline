import type { HomeNewsroomDesk, HomeNewsroomItem } from "@byline/newsroom-screens/home/newsroom-model";
import { compareAssignments, inView, isOverdue, type Assignment, type AssignmentsPayload, type AssignmentView, type Clock } from "./model";

/**
 * Home's Newsroom block (docs/newsroom-coordination.md#home): what needs an
 * editor across the newsroom, from the Assignments read model. Home never
 * recomputes this; it shows the few most urgent rows and links each list to
 * the matching Assignments view.
 */

export const HOME_NEWSROOM_LIMIT = 4;
const LISTS = ["overdue", "unassigned", "blocked", "review"] as const satisfies readonly AssignmentView[];

function item(row: Assignment, clock: Clock, admin: string): HomeNewsroomItem {
  const who = row.assignees.map((person) => person.name).join(", ");
  const context = row.source === "story" || row.source === "review" || row.source === "distribution" ? null : row.story?.name ?? row.projects[0]?.name ?? null;
  return {
    id: row.id,
    title: row.title,
    detail: [row.typeLabel, context, row.state === "blocked" ? row.blockedReason : who || null].filter(Boolean).join(" · "),
    href: `${admin}/assignments?view=all&item=${row.id}`,
    due: row.due,
    urgent: isOverdue(row, clock) || row.state === "blocked"
  };
}

export function homeNewsroomDesk(payload: AssignmentsPayload, admin: string): HomeNewsroomDesk {
  const clock: Clock = { now: new Date(payload.generatedAt), timeZone: payload.timezone };
  const viewer = payload.viewer.id;
  const lists = Object.fromEntries(LISTS.map((view) => {
    const rows = payload.assignments.filter((row) => inView(row, view, viewer, clock)).sort((a, b) => compareAssignments(a, b, clock));
    return [view, { count: rows.length, items: rows.slice(0, HOME_NEWSROOM_LIMIT).map((row) => item(row, clock, admin)), href: `${admin}/assignments?view=${view}` }];
  })) as HomeNewsroomDesk["lists"];
  return { lists, assignmentsHref: `${admin}/assignments?view=all` };
}
