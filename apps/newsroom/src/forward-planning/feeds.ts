import { createHash, randomBytes } from "node:crypto";
import { APIError, createLocalReq, type Payload } from "payload";
import { relationId } from "../access/user";
import { addDays, localDay, localToInstant, newsroomTimeZone } from "../domain/dates";
import type { User } from "../payload-types";
import { screenContext, type ScreenContext } from "../newsroom/screen-models";
import { newsroomOrigin } from "../newsroom/email-brand";
import { icalendar, type FeedEntry } from "./ical";
import { plannedEvents } from "./server";

/**
 * Private iCalendar feeds (docs/newsroom-coordination.md#private-calendar-feeds):
 * each person's own commitments, behind a revocable token. The feed is read
 * as that person, so it shows only what they could see in Byline, and only
 * while their account is enabled. Titles and times only.
 */

export const FEED_BACK_DAYS = 30;
export const FEED_AHEAD_DAYS = 180;
const LAST_USED_PRECISION_MS = 60 * 60_000;

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const system = { overrideAccess: true as const, depth: 0 };
const feedPath = (api: string, token: string) => `${api}/byline/ical/${token}`;

async function feedFor(payload: Payload, userId: number) {
  const found = await payload.find({ collection: "calendar-feeds", where: { user: { equals: userId } }, limit: 1, ...system });
  return found.docs[0] ?? null;
}

export async function feedStatus(ctx: ScreenContext) {
  const feed = await feedFor(ctx.req.payload, Number(ctx.user.id));
  return { active: feed !== null, createdAt: feed?.createdAt ?? null, lastUsedAt: feed?.lastUsedAt ?? null };
}

/** A new address, replacing any earlier one (which stops working at once). The token is returned only here. */
export async function rotateFeed(ctx: ScreenContext) {
  const token = randomBytes(32).toString("base64url");
  const existing = await feedFor(ctx.req.payload, Number(ctx.user.id));
  if (existing) await ctx.req.payload.update({ collection: "calendar-feeds", id: existing.id, data: { tokenHash: hash(token), lastUsedAt: null }, ...system, req: ctx.req });
  else await ctx.req.payload.create({ collection: "calendar-feeds", data: { user: Number(ctx.user.id), tokenHash: hash(token) }, ...system, req: ctx.req });
  const path = feedPath(ctx.req.payload.config.routes.api, token);
  const origin = newsroomOrigin();
  return { ...(await feedStatus(ctx)), path, url: origin ? `${origin}${path}` : null };
}

export async function revokeFeed(ctx: ScreenContext) {
  await ctx.req.payload.delete({ collection: "calendar-feeds", where: { user: { equals: ctx.user.id } }, ...system, req: ctx.req });
  return feedStatus(ctx);
}

/** The person's own commitments in the feed window, read as them. */
export async function feedEntries(ctx: ScreenContext): Promise<FeedEntry[]> {
  const today = localDay(ctx.now, ctx.timeZone);
  const from = addDays(today, -FEED_BACK_DAYS);
  const to = addDays(today, FEED_AHEAD_DAYS);
  const start = localToInstant(`${from}T00:00`, ctx.timeZone);
  const end = localToInstant(`${addDays(to, 1)}T00:00`, ctx.timeZone);
  const me = ctx.user.id;
  const asMe = { req: ctx.req, overrideAccess: false as const, depth: 0, pagination: false as const };
  const person = relationId(ctx.user.linkedPerson);
  const inRange = (field: string) => [{ [field]: { greater_than_equal: start } }, { [field]: { less_than: end } }];

  const [appointments, interviews, tasks, media, writing, editing, plans, meetings] = await Promise.all([
    ctx.req.payload.find({ collection: "appointments", where: { and: [{ assignees: { in: [me] } }, { scheduleMode: { equals: "exact" } }, { status: { not_equals: "cancelled" } }, ...inRange("startAt")] }, select: { title: true, startAt: true, endAt: true }, ...asMe }),
    ctx.req.payload.find({ collection: "collection-interviews", where: { and: [{ interviewers: { in: [me] } }, { scheduleMode: { equals: "exact" } }, { status: { not_equals: "cancelled" } }, ...inRange("startAt")] }, select: { interviewee: true, startAt: true, endAt: true }, ...asMe }),
    ctx.req.payload.find({ collection: "tasks", where: { and: [{ assignees: { in: [me] } }, { state: { equals: "open" } }, ...inRange("due")] }, select: { title: true, due: true }, ...asMe }),
    ctx.req.payload.find({ collection: "production-assignments", where: { and: [{ assignees: { in: [me] } }, { status: { not_in: ["done", "selected"] } }, ...inRange("deadline")] }, select: { title: true, deadline: true }, ...asMe }),
    person === null ? Promise.resolve({ docs: [] as Array<{ id: number }> }) : ctx.req.payload.find({ collection: "stories", where: { contributors: { in: [person] } }, select: { headline: true }, draft: true, ...asMe }),
    ctx.req.payload.find({ collection: "story-plans", where: { editor: { equals: me } }, select: { story: true }, ...asMe }),
    plannedEvents(ctx, { from, to }),
    ctx.req.payload.find({ collection: "meetings", where: { and: [{ attendees: { in: [me] } }, ...inRange("startAt")] }, select: { title: true, startAt: true, endAt: true, status: true }, ...asMe })
  ]);
  const storyIds = [...new Set([...writing.docs.map((story) => story.id), ...editing.docs.map((plan) => Number(relationId(plan.story)))].filter((id) => id > 0))];
  const deadlines = storyIds.length
    ? await ctx.req.payload.find({ collection: "story-plans", where: { and: [{ story: { in: storyIds } }, { deadline: { greater_than_equal: from } }, { deadline: { less_than_equal: to } }, { workflow: { not_equals: "dropped" } }] }, select: { story: true, deadline: true }, ...asMe })
    : { docs: [] as Array<{ id: number; story: unknown; deadline?: string | null }> };
  const headlines = storyIds.length
    ? new Map((await ctx.req.payload.find({ collection: "stories", where: { id: { in: storyIds } }, select: { headline: true }, draft: true, ...asMe })).docs.map((story) => [story.id, story.headline?.trim() || "Untitled story"]))
    : new Map<number, string>();

  const day = (instant: string) => localDay(instant, ctx.timeZone);
  return [
    ...appointments.docs.filter((row) => row.startAt).map((row) => ({ uid: `appointment-${row.id}`, title: row.title, start: row.startAt!, end: row.endAt ?? null, allDay: false })),
    ...meetings.docs.map((row) => ({ uid: `meeting-${row.id}`, title: row.title, start: row.startAt, end: row.endAt ?? null, allDay: false, cancelled: row.status === "cancelled" })),
    ...interviews.docs.filter((row) => row.startAt).map((row) => ({ uid: `interview-${row.id}`, title: `Interview: ${row.interviewee}`, start: row.startAt!, end: row.endAt ?? null, allDay: false })),
    ...tasks.docs.filter((row) => row.due).map((row) => ({ uid: `task-${row.id}`, title: `Due: ${row.title}`, start: day(row.due!), end: null, allDay: true })),
    ...media.docs.filter((row) => row.deadline).map((row) => ({ uid: `production-${row.id}`, title: `Due: ${row.title}`, start: day(row.deadline!), end: null, allDay: true })),
    ...deadlines.docs.filter((row) => row.deadline).map((row) => ({ uid: `story-deadline-${Number(relationId(row.story))}`, title: `Deadline: ${headlines.get(Number(relationId(row.story))) ?? "Story"}`, start: String(row.deadline).slice(0, 10), end: null, allDay: true })),
    ...plans.filter((item) => item.planId !== null && item.lead?.id === me && item.decision === "cover").map((item) => ({
      uid: `event-plan-${item.planId}`,
      title: `Covering: ${item.title}`,
      start: item.allDay ? day(item.startAt) : item.startAt,
      end: item.allDay ? (item.endAt ? day(item.endAt) : null) : item.endAt,
      allDay: item.allDay,
      cancelled: item.cancelled
    }))
  ];
}

/** `GET /api/byline/ical/:token` — no session; the token is the credential. */
export async function feedResponse(payload: Payload, token: string, now = new Date()): Promise<Response> {
  const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return notFound();
  const found = await payload.find({ collection: "calendar-feeds", where: { tokenHash: { equals: hash(token) } }, limit: 1, ...system });
  const feed = found.docs[0];
  if (!feed) return notFound();
  const user = await payload.findByID({ collection: "users", id: Number(relationId(feed.user)), ...system }).catch(() => null) as User | null;
  if (!user || user.enabled === false) return notFound();
  const req = await createLocalReq({ user: { ...user, collection: "users" } as never }, payload);
  let ctx: ScreenContext;
  try {
    ctx = screenContext(req, newsroomTimeZone(), now);
  } catch (error) {
    if (error instanceof APIError) return notFound();
    throw error;
  }
  const entries = await feedEntries(ctx);
  if (!feed.lastUsedAt || now.getTime() - Date.parse(feed.lastUsedAt) > LAST_USED_PRECISION_MS) {
    await payload.update({ collection: "calendar-feeds", id: feed.id, data: { lastUsedAt: now.toISOString() }, ...system }).catch(() => undefined);
  }
  const host = (() => { try { return new URL(newsroomOrigin()).host || "byline"; } catch { return "byline"; } })();
  const body = icalendar(entries, { name: "Byline: my newsroom work", timeZone: ctx.timeZone, now, host });
  return new Response(body, { status: 200, headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": "inline; filename=\"byline.ics\"", "Cache-Control": "private, max-age=300", "X-Robots-Tag": "noindex" } });
}
