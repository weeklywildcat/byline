/**
 * Meetings: shapes shared by the server and the Calendar's meeting sheet
 * (docs/newsroom-coordination.md#phase-3). Pure; no Payload.
 */

export type MeetingPerson = { id: number; name: string };
export type MeetingStatus = "scheduled" | "held" | "cancelled";
export const MEETING_STATUS_LABELS: Record<MeetingStatus, string> = { scheduled: "Scheduled", held: "Held", cancelled: "Cancelled" };

export type MeetingSummary = {
  id: number;
  title: string;
  startAt: string;
  endAt: string | null;
  series: string | null;
  location: string | null;
  status: MeetingStatus;
  attendees: MeetingPerson[];
};

export type MeetingDecision = { id: string; text: string; decidedAt: string; decidedBy: MeetingPerson | null };

/** An action item: an ordinary task with `meeting` set. */
export type ActionItem = {
  id: number;
  title: string;
  assignee: MeetingPerson | null;
  /** A UTC instant, or null. */
  due: string | null;
  done: boolean;
  meeting: { id: number; title: string; startAt: string };
  /** Where the task lives (Assignments), below the admin route. */
  path: string;
};

export type AgendaTone = "overdue" | "blocked" | "changed" | "undecided" | "due";
export type AgendaItem = { id: string; title: string; detail: string; path: string; tone: AgendaTone | null };

/**
 * What the meeting should cover, read live: nothing here is stored, so the
 * agenda is always today's truth and needs no upkeep.
 */
export type MeetingAgenda = {
  /** The newsroom days the agenda looks ahead over (the meeting's day and the next two weeks). */
  from: string;
  to: string;
  pitches: AgendaItem[];
  coverage: AgendaItem[];
  attention: AgendaItem[];
  milestones: AgendaItem[];
  /** Open action items from earlier meetings in the same series. */
  carriedForward: ActionItem[];
};

export type MeetingDetail = MeetingSummary & {
  notes: string;
  decisions: MeetingDecision[];
  actionItems: ActionItem[];
  agenda: MeetingAgenda;
  updatedAt: string;
  can: { edit: boolean; notes: boolean; addItems: boolean; assignOthers: boolean };
  /** Everyone who can attend or take an action item (enabled accounts). */
  people: MeetingPerson[];
  /** Series keys already in use, to pick from. */
  seriesOptions: string[];
};

export type MeetingInput = {
  title?: string;
  /** Naive newsroom-local `YYYY-MM-DDTHH:mm`, or an instant. */
  startAt?: string;
  endAt?: string | null;
  series?: string | null;
  location?: string | null;
  status?: MeetingStatus;
  attendeeIds?: number[];
  notes?: string;
  expectedUpdatedAt?: string;
};

export type ActionItemInput = { title?: string; assigneeId?: number | null; dueAt?: string | null };

export const AGENDA_DAYS = 14;
export const AGENDA_LIMIT = 20;

export const isMeetingStatus = (value: unknown): value is MeetingStatus => value === "scheduled" || value === "held" || value === "cancelled";

/** "Weekly budget" for the series key "weekly-budget". */
export function seriesLabel(key: string | null): string {
  if (!key) return "";
  const words = key.split("-").filter(Boolean).join(" ");
  return words ? words[0]!.toUpperCase() + words.slice(1) : "";
}

/** Soonest first; undated last; then by title. */
export function compareActionItems(a: ActionItem, b: ActionItem): number {
  if (a.done !== b.done) return a.done ? 1 : -1;
  if (a.due && b.due && a.due !== b.due) return a.due.localeCompare(b.due);
  if (Boolean(a.due) !== Boolean(b.due)) return a.due ? -1 : 1;
  return a.meeting.startAt.localeCompare(b.meeting.startAt) || a.title.localeCompare(b.title);
}
