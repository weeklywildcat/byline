/**
 * Newsroom activity as every screen shows it (docs/newsroom-activity.md):
 * Home, the Activity workspace, staff profiles, a Story and a Project.
 *
 * The server sends finished, access-checked entries: who, through what, the
 * phrase and the record it links to. This module only groups and words them;
 * it never decides what a reader may see.
 */

export const ACTIVITY_CATEGORIES = ["stories", "review", "publishing", "reporting", "media", "projects", "data"] as const;
export type ActivityCategory = (typeof ACTIVITY_CATEGORIES)[number];

export const CATEGORY_LABELS: Record<ActivityCategory, string> = {
  stories: "Writing and editing",
  review: "Review and comments",
  publishing: "Publishing",
  reporting: "Reporting",
  media: "Photography and media",
  projects: "Projects and tasks",
  data: "Polls and data"
};

export const isActivityCategory = (value: unknown): value is ActivityCategory => typeof value === "string" && (ACTIVITY_CATEGORIES as readonly string[]).includes(value);

/** direct: in Byline; integration: through a connected app; system: Byline itself; unknown: recorded before Byline kept the origin. */
export type ActivityOrigin = "direct" | "integration" | "system" | "unknown";
export type ApplicationIcon = "chatgpt" | "claude" | "generic";
export type ActivityApplication = { id: string; name: string; icon: ApplicationIcon };

/** A staff account as activity shows it. `active: false`: the account is disabled or gone; the name stays. */
export type ActivityPerson = { id: number; name: string; avatarUrl?: string | null; href?: string | null; active?: boolean };

export type ActivityAttribution = {
  origin: ActivityOrigin;
  application: ActivityApplication | null;
  /** A system action someone arranged (a scheduled publication): who arranged it. */
  onBehalfOf?: ActivityPerson | null;
};

export type ActivitySubjectKind = "story" | "project" | "media" | "poll" | "data-project";
export type ActivitySubject = { kind: ActivitySubjectKind; id: number; label: string; href: string | null; image?: boolean };

export type HistoricalActivity = {
  source: "ionos_wp" | "bell_wp";
  evidence: "revision" | "recorded" | "unattributed" | "verified-media";
};
export const historicalSourceLabel = (source: HistoricalActivity["source"]) => source === "ionos_wp" ? "IONOS WordPress" : "Self-hosted WordPress";

export type ActivityEntry = {
  /** Stable across pages: `a:<log id>` or `v:<version id>`. */
  id: string;
  action: string;
  category: ActivityCategory;
  /** Follows the actor's name. `{subject}` is the linked record. */
  text: string;
  /** How a burst of this action on one subject reads: `{count}`, `{subject}`, `{things}`. */
  plural?: string | null;
  occurredAt: string;
  actor: ActivityPerson | null;
  attribution: ActivityAttribution;
  subject: ActivitySubject | null;
  /** Only for records recovered from a previous newsroom installation. */
  historical?: HistoricalActivity;
  /** The specific thing within the subject (a milestone, a decision, a task), when the reader may see it. */
  detail?: string | null;
  /** The Project or Story the subject belongs to, when it helps. */
  context?: { label: string; href: string | null } | null;
};

export type ActivityPage = { items: ActivityEntry[]; nextCursor: string | null; timezone: string; generatedAt: string };

export type ActivityScope = "mine" | "newsroom";
export type ActivityFilters = {
  scope: ActivityScope;
  person: number | null;
  category: ActivityCategory | null;
  story: number | null;
  project: number | null;
  /** Newsroom-local days, inclusive. */
  from: string | null;
  to: string | null;
};
export const EMPTY_ACTIVITY_FILTERS: ActivityFilters = { scope: "newsroom", person: null, category: null, story: null, project: null, from: null, to: null };

export type ActivityFilterOptions = {
  people: ActivityPerson[];
  projects: Array<{ id: number; name: string }>;
  categories: Array<{ id: ActivityCategory; label: string }>;
};

/** The query string the activity endpoint reads. */
export function activityQuery(filters: Partial<ActivityFilters>, cursor?: string | null, limit?: number): string {
  const params = new URLSearchParams();
  if (filters.scope === "mine") params.set("scope", "mine");
  for (const key of ["person", "category", "story", "project", "from", "to"] as const) {
    const value = filters[key];
    if (value !== null && value !== undefined && value !== "") params.set(key, String(value));
  }
  if (cursor) params.set("cursor", cursor);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  return query ? `?${query}` : "";
}

/* ---------------------------------------------------------------- grouping */

/** A row the feed shows: one entry, or a burst of the same action on the same subject by the same person. */
export type ActivityGroup = { key: string; entries: ActivityEntry[]; first: ActivityEntry; count: number };

const BURST_MS = 45 * 60 * 1000;
const sameAttribution = (a: ActivityAttribution, b: ActivityAttribution) => a.origin === b.origin && (a.application?.id ?? "") === (b.application?.id ?? "");
const sameSubject = (a: ActivityEntry, b: ActivityEntry) => a.action === "media-uploaded" || a.action === "media-updated" || (a.subject?.kind === b.subject?.kind && a.subject?.id === b.subject?.id && a.subject !== null);

/**
 * Bursts of related edits and bulk uploads read as one row (newest first in,
 * newest first out). Only consecutive entries group, and only with the same
 * person, app, action and subject within 45 minutes of each other, so the
 * order of what happened is never rearranged. The entries stay inside the
 * group: nothing about the detailed record is lost.
 */
export function groupActivity(entries: ActivityEntry[]): ActivityGroup[] {
  const groups: ActivityGroup[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    const previous = last?.entries[last.entries.length - 1];
    if (last && previous && last.first.plural && entry.action === previous.action && entry.actor?.id === previous.actor?.id && entry.actor !== null
      && sameAttribution(entry.attribution, previous.attribution) && entry.historical?.source === previous.historical?.source && entry.historical?.evidence === previous.historical?.evidence && sameSubject(entry, previous)
      && Math.abs(Date.parse(previous.occurredAt) - Date.parse(entry.occurredAt)) <= BURST_MS) {
      last.entries.push(entry);
      last.count += 1;
      continue;
    }
    groups.push({ key: entry.id, entries: [entry], first: entry, count: 1 });
  }
  return groups;
}

/** "photos" when everything in the burst is a picture, otherwise "files". */
function things(group: ActivityGroup) {
  return group.entries.every((entry) => entry.subject?.image) ? "photos" : "files";
}

export type SentencePart = { kind: "text"; text: string } | { kind: "subject"; subject: ActivitySubject };

/** The sentence after the actor's name, split so the subject can be a link. */
export function activitySentence(group: ActivityGroup): SentencePart[] {
  const { first, count } = group;
  const bulkMedia = count > 1 && (first.action === "media-uploaded" || first.action === "media-updated");
  const template = count > 1 && first.plural ? first.plural : first.text;
  const filled = template.replace("{count}", String(count)).replace("{things}", things(group));
  const parts: SentencePart[] = [];
  const [before, after] = filled.split("{subject}");
  if (after === undefined || !first.subject || bulkMedia) {
    // A grouped upload names the count, not one of the files.
    parts.push({ kind: "text", text: (after === undefined ? before! : `${before}${after}`).replace(/\s+/g, " ").trim() });
    return parts;
  }
  if (before) parts.push({ kind: "text", text: before });
  parts.push({ kind: "subject", subject: first.subject });
  if (after) parts.push({ kind: "text", text: after });
  return parts;
}

/** The whole row as one plain sentence, for accessible names and tests. */
export function activityPlainText(group: ActivityGroup): string {
  const actor = actorLabel(group.first);
  const sentence = activitySentence(group).map((part) => part.kind === "text" ? part.text : part.subject.label).join("");
  return `${actor} ${sentence}`.replace(/\s+/g, " ").trim();
}

/** Who to name: the person; Byline for its own work; "A staff member" when the record predates attribution or the account is gone. */
export function actorLabel(entry: Pick<ActivityEntry, "actor" | "attribution" | "historical">): string {
  if (entry.actor) return entry.actor.name;
  if (entry.historical) return "Unknown actor";
  return entry.attribution.origin === "system" ? "Byline" : "A staff member";
}

/* ------------------------------------------------------------------ dates */

const dayKey = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

/** "Today", "Yesterday", "Thursday", or "December 1, 2026" for older days. */
export function dayHeading(day: string, timeZone: string, now: Date): string {
  const today = dayKey(now.toISOString(), timeZone);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000).toISOString(), timeZone);
  if (day === today) return "Today";
  if (day === yesterday) return "Yesterday";
  const date = new Date(`${day}T12:00:00Z`);
  const days = (Date.parse(`${today}T12:00:00Z`) - date.getTime()) / 86_400_000;
  if (days > 0 && days < 7) return new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone: "UTC" }).format(date);
  const sameYear = day.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), timeZone: "UTC" }).format(date);
}

/** Groups by newsroom-local day, newest first, keeping the order within each day. */
export function activityByDay(groups: ActivityGroup[], timeZone: string): Array<{ day: string; groups: ActivityGroup[] }> {
  const days: Array<{ day: string; groups: ActivityGroup[] }> = [];
  for (const group of groups) {
    const day = dayKey(group.first.occurredAt, timeZone);
    const last = days[days.length - 1];
    if (last?.day === day) last.groups.push(group);
    else days.push({ day, groups: [group] });
  }
  return days;
}

/* ------------------------------------------------------------- profiles */

export type ContributionDay = { day: string; count: number; categories: Partial<Record<ActivityCategory, number>> };

export type StaffProfile = {
  person: ActivityPerson & { role: string; newsroomRole: string | null; bio: string | null; pronouns: string | null; publicHref: string | null; self: boolean };
  /** From the existing presence heartbeat: never a location. */
  presence: "active" | "away" | "offline" | null;
  contributions: {
    start: string;
    end: string;
    days: ContributionDay[];
    totals: Partial<Record<ActivityCategory, number>>;
    /** True when the window held more records than Byline reads at once. */
    partial: boolean;
  };
  /** Public credit: published stories this person is bylined on. Not the same as who published them. */
  credits: { stories: Array<{ id: number; title: string; href: string; publishedAt: string | null }>; total: number };
  timezone: string;
};

/** Whole weeks (Sunday first) ending with the week holding `end`, each day with its count. Days outside the window are null. */
export function contributionWeeks(profile: StaffProfile["contributions"]): Array<Array<ContributionDay | null>> {
  const byDay = new Map(profile.days.map((day) => [day.day, day]));
  const start = new Date(`${profile.start}T12:00:00Z`);
  const end = new Date(`${profile.end}T12:00:00Z`);
  const cursor = new Date(start);
  cursor.setUTCDate(cursor.getUTCDate() - cursor.getUTCDay());
  const weeks: Array<Array<ContributionDay | null>> = [];
  while (cursor <= end) {
    const week: Array<ContributionDay | null> = [];
    for (let index = 0; index < 7; index += 1) {
      const day = cursor.toISOString().slice(0, 10);
      week.push(cursor < start || cursor > end ? null : byDay.get(day) ?? { day, count: 0, categories: {} });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    weeks.push(week);
  }
  return weeks;
}

/** Shade 0–4 relative to this person's own busiest days, never a score against colleagues. */
export function contributionLevel(count: number, max: number): 0 | 1 | 2 | 3 | 4 {
  if (count <= 0 || max <= 0) return 0;
  const ratio = count / max;
  return ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
}
