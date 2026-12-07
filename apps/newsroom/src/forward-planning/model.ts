/**
 * Forward planning (docs/newsroom-coordination.md#phase-2): the newsroom's
 * decision about real-world events. Pure and shared by the server, the
 * Calendar, the iCalendar feed and tests.
 *
 * An event plan either points at a public school event (`events`), whose
 * title and time stay authoritative there, or is a private newsroom event
 * with its own title and time (a closed meeting, a scrimmage). Private events
 * never enter `events`, so no public projection can carry them.
 */

export const PLAN_DECISIONS = ["undecided", "cover", "skip"] as const;
export type PlanDecision = (typeof PLAN_DECISIONS)[number];
export const DECISION_LABELS: Record<PlanDecision, string> = { undecided: "Undecided", cover: "Covering", skip: "Not covering" };

/** What coverage of an event produces. Each output may point at the Story that fulfils it; it never copies it. */
export const OUTPUT_KINDS = ["preview", "live", "photos", "video", "recap", "social", "newsletter", "other"] as const;
export type OutputKind = (typeof OUTPUT_KINDS)[number];
export const OUTPUT_LABELS: Record<OutputKind, string> = {
  preview: "Preview story",
  live: "Live coverage",
  photos: "Photos",
  video: "Video",
  recap: "Recap story",
  social: "Social posts",
  newsletter: "Newsletter item",
  other: "Other"
};

export const PLAN_LIMITS = { title: 200, location: 200, notes: 2000, outputs: 12, outputNote: 200 } as const;
/** How far ahead the forward-planning panel looks by default, and at most. */
export const FORWARD_DAYS = 21;
export const MAX_FORWARD_DAYS = 120;

export type PlanPerson = { id: number; name: string };
export type PlanOutput = { id: string; kind: OutputKind; note: string | null; storyId: number | null; storyTitle: string | null };

/** How a linked event has changed since the plan last saw it. */
export type EventChange = { cancelled: boolean; moved: boolean; previousStartAt: string | null };

/** One event on the planning horizon: a public event with or without a plan, or a private plan. */
export type PlannedEvent = {
  /** `event-<id>` for an event with no plan yet, otherwise `plan-<id>`. */
  key: string;
  eventId: number | null;
  planId: number | null;
  title: string;
  startAt: string;
  endAt: string | null;
  allDay: boolean;
  location: string | null;
  eventType: string | null;
  /** Public events can be cancelled at the source; private plans are simply deleted. */
  cancelled: boolean;
  private: boolean;
  decision: PlanDecision | null;
  lead: PlanPerson | null;
  projectId: number | null;
  sectionId: number | null;
  notes: string | null;
  outputs: PlanOutput[];
  change: EventChange | null;
  updatedAt: string | null;
  can: { plan: boolean; edit: boolean; editOutputs: boolean };
};

/** An appointment that probably needs moving because its event moved or was cancelled. */
export type AffectedAppointment = { id: number; title: string; storyId: number; storyTitle: string; startAt: string };

export type PlannedEventDetail = PlannedEvent & { affectedAppointments: AffectedAppointment[] };

export type ForwardPlanningPayload = {
  timezone: string;
  from: string;
  to: string;
  items: PlannedEvent[];
  counts: { undecided: number; changed: number; covering: number };
  canPlan: boolean;
  /** Enabled accounts, for choosing a lead; only editors receive it. */
  people: PlanPerson[];
};

/** A linked event's change since the plan last acknowledged it, or null. */
export function eventChange(event: { startAt: string; eventStatus?: string | null }, seen: { startAt: string | null; status: string | null }): EventChange | null {
  const cancelled = event.eventStatus === "canceled" && seen.status !== "canceled";
  const moved = seen.startAt !== null && Date.parse(seen.startAt) !== Date.parse(event.startAt);
  return cancelled || moved ? { cancelled, moved, previousStartAt: moved ? seen.startAt : null } : null;
}

/** Still waiting on an editor: no plan, or a plan without a decision, for an event that is still on. */
export const needsDecision = (item: Pick<PlannedEvent, "decision" | "cancelled">) => !item.cancelled && (item.decision === null || item.decision === "undecided");

export function planningCounts(items: PlannedEvent[]): ForwardPlanningPayload["counts"] {
  return {
    undecided: items.filter(needsDecision).length,
    changed: items.filter((item) => item.change !== null).length,
    covering: items.filter((item) => item.decision === "cover" && !item.cancelled).length
  };
}

/** Earliest first; on the same instant, changed plans, then undecided, then the rest. */
export function comparePlanned(a: PlannedEvent, b: PlannedEvent): number {
  const time = Date.parse(a.startAt) - Date.parse(b.startAt);
  if (time) return time;
  const rank = (item: PlannedEvent) => (item.change ? 0 : needsDecision(item) ? 1 : 2);
  return rank(a) - rank(b) || a.title.localeCompare(b.title) || a.key.localeCompare(b.key);
}

/** Parse `event-12` / `plan-4`. */
export function parsePlanKey(value: unknown): { kind: "event" | "plan"; id: number } | null {
  const match = /^(event|plan)-(\d{1,12})$/.exec(String(value ?? ""));
  if (!match) return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) && id > 0 ? { kind: match[1] as "event" | "plan", id } : null;
}

export const isDecision = (value: unknown): value is PlanDecision => PLAN_DECISIONS.includes(value as PlanDecision);
export const isOutputKind = (value: unknown): value is OutputKind => OUTPUT_KINDS.includes(value as OutputKind);
