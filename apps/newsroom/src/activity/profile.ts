import type { ActivityCategory, ContributionDay, StaffProfile } from "@byline/newsroom-screens/activity/activity-model";
import { APIError } from "payload";
import { relationId } from "../access/user";
import { addDays, localDay, localToInstant } from "../domain/dates";
import { effectivePresence } from "../domain/presence";
import { ROLE_OPTIONS } from "../domain/vocabulary";
import { readPresenceSessions } from "../db/presence-sessions";
import { readableStories, type ScreenContext } from "../newsroom/screen-models";
import { ACTIVITY_CATALOG, isActivityAction, REPORTING_ACTIONS } from "./catalog";
import { staffHref, staffPeople, storyHref } from "./feed";

/**
 * A staff member's internal profile (docs/newsroom-activity.md#staff-profiles):
 * who they are in the newsroom, their public byline credits, and a year of
 * contributions. Read entirely as the viewer, so it shows only work the
 * viewer could already open; it is never a ranking and has no scores.
 */

/** Records read per source for a year of contributions. A busier year is marked partial rather than read without bound. */
const CONTRIBUTION_READ_LIMIT = 5000;
const CREDITS_SHOWN = 6;

type LogRow = { story?: unknown; project?: unknown; action: string; recordId?: number | null; recordKey?: string | null; subject?: string | null; createdAt: string };
type VersionRow = { parent: unknown; updatedAt: string };

const num = (value: unknown) => {
  const id = Number(relationId(value));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/**
 * One contribution per kind of work, per thing worked on, per day: forty
 * autosaves to one story are one day of writing, a bulk upload is one day of
 * photography. Counting what was worked on, not how many saves it took, keeps
 * the calendar honest across people who save often and people who don't.
 */
export function contributionKey(category: ActivityCategory, day: string, row: { action: string; story?: number | null; project?: number | null; subject?: string | null; recordId?: number | null; recordKey?: string | null }): string {
  if (row.action === "media-uploaded" || row.action === "media-updated") return `${category}|${day}|${row.action}`;
  const thing = row.story ? `s${row.story}` : row.project ? `p${row.project}:${row.subject ?? ""}:${row.recordKey ?? row.recordId ?? ""}` : `${row.subject ?? "x"}${row.recordId ?? ""}`;
  return `${category}|${day}|${thing}`;
}

export function tallyContributions(entries: Array<{ key: string; category: ActivityCategory; day: string }>): { days: ContributionDay[]; totals: Partial<Record<ActivityCategory, number>> } {
  const seen = new Set<string>();
  const byDay = new Map<string, ContributionDay>();
  const totals: Partial<Record<ActivityCategory, number>> = {};
  for (const entry of entries) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    const day = byDay.get(entry.day) ?? { day: entry.day, count: 0, categories: {} };
    day.count += 1;
    day.categories[entry.category] = (day.categories[entry.category] ?? 0) + 1;
    byDay.set(entry.day, day);
    totals[entry.category] = (totals[entry.category] ?? 0) + 1;
  }
  return { days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)), totals };
}

export function contributionWindow(ctx: Pick<ScreenContext, "now" | "timeZone">, year: string | null) {
  const today = localDay(ctx.now, ctx.timeZone);
  if (year === null) return { start: addDays(today, -364), end: today };
  if (!/^\d{4}$/.test(year) || Number(year) < 1900 || year > today.slice(0, 4)) throw new APIError("That contribution year isn't valid.", 400);
  return { start: `${year}-01-01`, end: year === today.slice(0, 4) ? today : `${year}-12-31` };
}

async function contributions(ctx: ScreenContext, userId: number, year: string | null): Promise<StaffProfile["contributions"]> {
  const { start, end } = contributionWindow(ctx, year);
  const since = localToInstant(`${start}T00:00`, ctx.timeZone);
  const until = localToInstant(`${addDays(end, 1)}T00:00`, ctx.timeZone);
  const [log, versions] = await Promise.all([
    ctx.req.payload.find({
      collection: "story-activity", sort: "-createdAt", limit: CONTRIBUTION_READ_LIMIT, pagination: false, depth: 0, req: ctx.req, overrideAccess: false,
      where: { and: [{ actor: { equals: userId } }, { createdAt: { greater_than_equal: since } }, { createdAt: { less_than: until } }, { action: { not_in: REPORTING_ACTIONS } }] },
      select: { story: true, project: true, action: true, recordId: true, recordKey: true, subject: true, createdAt: true }
    }),
    ctx.req.payload.findVersions({
      collection: "stories", sort: "-updatedAt", limit: CONTRIBUTION_READ_LIMIT, pagination: false, depth: 0, req: ctx.req, overrideAccess: false,
      where: { and: [{ "version.versionActor": { equals: userId } }, { "version._status": { equals: "draft" } }, { updatedAt: { greater_than_equal: since } }, { updatedAt: { less_than: until } },
        { or: [{ "version.versionRestored": { exists: false } }, { "version.versionRestored": { equals: false } }] }] },
      select: { parent: true, updatedAt: true }
    })
  ]);
  const logs = log.docs as unknown as LogRow[];
  const edits = versions.docs as unknown as VersionRow[];
  const storyIds = [...new Set([...logs.map((row) => num(row.story)), ...edits.map((row) => num(row.parent))].filter((id): id is number => id !== null))];
  const readable = new Set((await readableStories(ctx, storyIds, { id: true })).map((story) => story.id));
  const entries: Array<{ key: string; category: ActivityCategory; day: string }> = [];
  for (const row of logs) {
    if (!isActivityAction(row.action)) continue;
    const story = num(row.story);
    if (story !== null && !readable.has(story)) continue;
    const category = ACTIVITY_CATALOG[row.action].category;
    const day = localDay(row.createdAt, ctx.timeZone);
    entries.push({ category, day, key: contributionKey(category, day, { ...row, story, project: num(row.project) }) });
  }
  for (const row of edits) {
    const story = num(row.parent);
    if (story === null || !readable.has(story)) continue;
    const day = localDay(row.updatedAt, ctx.timeZone);
    entries.push({ category: "stories", day, key: contributionKey("stories", day, { action: "story-edited", story }) });
  }
  return { start, end, ...tallyContributions(entries), partial: logs.length >= CONTRIBUTION_READ_LIMIT || edits.length >= CONTRIBUTION_READ_LIMIT };
}

/** Published stories carrying this person's public byline. Bylines are People, so this follows the account's linked person. */
async function credits(ctx: ScreenContext, personId: number | null): Promise<StaffProfile["credits"]> {
  if (personId === null) return { stories: [], total: 0 };
  const found = await ctx.req.payload.find({
    collection: "stories", where: { and: [{ contributors: { in: [personId] } }, { _status: { equals: "published" } }] },
    sort: "-publishedAt", limit: CREDITS_SHOWN, depth: 0, select: { headline: true, publishedAt: true }, req: ctx.req, overrideAccess: false
  });
  return {
    stories: found.docs.map((story) => ({ id: story.id, title: story.headline?.trim() || "Untitled story", href: storyHref(ctx, story.id), publishedAt: story.publishedAt ?? null })),
    total: found.totalDocs
  };
}

export async function staffProfile(ctx: ScreenContext, userId: number, year: string | null = null): Promise<StaffProfile> {
  const user = await ctx.req.payload.findByID({
    collection: "users", id: userId, depth: 0, disableErrors: true, req: ctx.req, overrideAccess: false,
    select: { name: true, role: true, enabled: true, linkedPerson: true }
  });
  if (!user) throw new APIError("That staff member isn't in this newsroom.", 404);
  const personId = num(user.linkedPerson);
  const [people, person, sessions, contributed, credited] = await Promise.all([
    staffPeople(ctx, [user.id]),
    personId === null ? null : ctx.req.payload.findByID({
      collection: "people", id: personId, depth: 0, disableErrors: true, req: ctx.req, overrideAccess: false,
      select: { newsroomRole: true, shortBio: true, pronouns: true, slug: true, hasProfilePage: true, status: true }
    }),
    // Presence is a heartbeat Byline already shares with every signed-in account; never a location here.
    user.enabled === false ? null : readPresenceSessions(ctx.req.payload, [user.id], ctx.now.getTime()),
    contributions(ctx, user.id, year),
    credits(ctx, personId)
  ]);
  const base = people.get(user.id) ?? { id: user.id, name: user.name, avatarUrl: null, href: staffHref(ctx, user.id), active: user.enabled !== false };
  const site = process.env.BYLINE_PUBLIC_SITE_URL?.replace(/\/$/, "");
  const publicHref = site && person?.hasProfilePage && person.slug ? `${site}/author/${person.slug}/` : null;
  return {
    person: {
      ...base,
      role: ROLE_OPTIONS.find((option) => option.value === user.role)?.label ?? "Staff",
      newsroomRole: person?.newsroomRole?.trim() || null,
      bio: person?.shortBio?.trim() || null,
      pronouns: person?.pronouns?.trim() || null,
      publicHref,
      self: user.id === Number(ctx.user.id)
    },
    presence: sessions ? effectivePresence(sessions.get(user.id) ?? [], ctx.now.getTime()).state : null,
    contributions: contributed,
    credits: credited,
    timezone: ctx.timeZone
  };
}
