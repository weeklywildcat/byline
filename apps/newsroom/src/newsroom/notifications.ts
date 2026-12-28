import {
  describeNotification, DIGEST_LIMIT, isNotificationKind, NOTIFICATION_PREFERENCES_KEY, notificationEmail, reminderFacts, resolveNotificationPreferences,
  type DigestItem, type NotificationFacts, type NotificationKind, type NotificationPreferences, notificationPath,
  ACTION_KINDS, asksForAction, assignmentKey, isUrgent, notificationAction, notificationKicker, notificationSubject, pushMessage, quietUntil
} from "../domain/notifications";
import type { Payload, PayloadRequest, TaskConfig, Where } from "payload";
import { relationId, relationIds, requestUser, type NewsroomUser } from "../access/user";
import { addDays, localDay, localToInstant, newsroomTimeZone } from "../domain/dates";
import { reviewerIds } from "../domain/review";
import { emailBrand, emailDateline, newsroomOrigin } from "./email-brand";
import { devicesFor, pushConfigured, sendToDevices, usersWithDevices, type PushTransport } from "./push";
import type { ScreenContext } from "./screen-models";

/**
 * Newsroom notifications are delivered to the in-app inbox, by Web Push to the
 * devices a person turned on (`push.ts`, when VAPID keys are set) and, when SMTP
 * is configured, by email. Future reminders reuse Payload's jobs queue.
 *
 * Triggers are collection hooks (`notification-hooks.ts`) that call
 * `notify()` inside the saving request's transaction, so a notification exists
 * exactly when the change that caused it commits. A notification never fails
 * or slows a save: delivery by email and push is queued on the `maintenance`
 * queue. Preferences are the account's Payload Preferences (never a Users
 * field); defaults are all on.
 */

export const NOTIFICATION_QUEUE = "maintenance";
export const DELIVER_NOTIFICATION_TASK = "deliver-notification";
export const DUE_DIGEST_TASK = "send-due-digest";
export const DELIVER_PUSH_TASK = "deliver-push";
/** Read notices are kept this long; unread ones twice as long. */
const RETENTION_DAYS = 60;

type Id = number | string;
const system = (req?: PayloadRequest) => ({ req, depth: 0, overrideAccess: true as const });
const text = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max) : "");

/** Email is configured when a transport was supplied (`BYLINE_SMTP_URL`); otherwise inbox only. */
export const emailConfigured = () => Boolean(process.env.BYLINE_SMTP_URL?.trim());

/* ---------------------------------------------------------------- preferences */

export async function preferencesFor(payload: Payload, userIds: readonly Id[], req?: PayloadRequest): Promise<Map<string, NotificationPreferences>> {
  const result = new Map<string, NotificationPreferences>();
  for (const id of userIds) result.set(String(id), resolveNotificationPreferences(undefined));
  if (!userIds.length) return result;
  const { docs } = await payload.find({
    collection: "payload-preferences", pagination: false, ...system(req),
    where: { and: [{ key: { equals: NOTIFICATION_PREFERENCES_KEY } }, { "user.relationTo": { equals: "users" } }, { "user.value": { in: [...userIds] } }] }
  });
  for (const row of docs) {
    const owner = relationId((row.user as { value?: unknown } | undefined)?.value);
    if (owner !== null) result.set(String(owner), resolveNotificationPreferences(row.value));
  }
  return result;
}

/* --------------------------------------------------------------------- notify */

export type NotifyInput = {
  kind: NotificationKind;
  /** A function when finding them takes a query, so that failing is caught here too and never fails the save. */
  recipients: ReadonlyArray<unknown> | (() => Promise<ReadonlyArray<unknown>>);
  story?: unknown;
  /** A short reference, never copied story text: a task title, "editor"/"byline", a failed job's name. */
  detail?: string;
  data?: object;
  /** Makes the notification idempotent per recipient (a retried job never repeats). */
  dedupe?: string;
  /** Defaults to the signed-in account; a person is never notified of their own action. */
  actor?: unknown;
};

/**
 * Records a notification for each recipient who wants it (in the inbox, by
 * email, by push, or several) and queues email and push delivery. Returns how many were created.
 * Never throws: a failure is logged and the caller's save proceeds.
 */
export async function notify(req: PayloadRequest, input: NotifyInput): Promise<number> {
  try {
    const context = (req.context ?? {}) as Record<string, unknown>;
    if (context.bylineImport === true || context.bylineSuppressNotifications === true) return 0;
    const actor = input.actor !== undefined ? relationId(input.actor) : (requestUser(req)?.id ?? null);
    const recipients = typeof input.recipients === "function" ? await input.recipients() : input.recipients;
    const wanted = [...new Set(recipients.map(relationId).filter((id): id is Id => id !== null && String(id) !== String(actor)))];
    if (!wanted.length) return 0;
    const { payload } = req;
    const [{ docs: users }, preferences, devices] = await Promise.all([
      payload.find({ collection: "users", where: { and: [{ id: { in: wanted } }, { enabled: { equals: true } }] }, pagination: false, select: { email: true }, ...system(req) }),
      preferencesFor(payload, wanted, req),
      pushConfigured() ? usersWithDevices(payload, wanted, req) : new Set<string>()
    ]);
    const urgent = isUrgent({ kind: input.kind, reminder: reminderFacts(input.data) });
    let created = 0;
    for (const user of users) {
      const chosen = preferences.get(String(user.id)) ?? resolveNotificationPreferences(undefined);
      const inbox = chosen.inApp[input.kind];
      const email = chosen.email[input.kind] && Boolean(user.email) && emailConfigured();
      const push = chosen.push[input.kind] && devices.has(String(user.id));
      if (!inbox && !email && !push) continue;
      const dedupeKey = input.dedupe ? `${input.dedupe}:${user.id}` : undefined;
      if (dedupeKey) {
        const existing = await payload.find({ collection: "notifications", where: { dedupeKey: { equals: dedupeKey } }, limit: 1, select: {}, ...system(req) });
        if (existing.docs.length) continue;
      }
      const row = await payload.create({
        collection: "notifications", ...system(req),
        data: {
          recipient: user.id, kind: input.kind, inbox, emailState: email ? "pending" : "none", pushState: push ? "pending" : "none", dedupeKey,
          story: relationId(input.story) as number | undefined, actor: (actor ?? undefined) as number | undefined,
          detail: input.detail ? text(input.detail, 200) : undefined, data: input.data as never
        }
      });
      created += 1;
      const jobs = payload.jobs as unknown as { queue: (args: Record<string, unknown>) => Promise<unknown> };
      if (email) await jobs.queue({ task: DELIVER_NOTIFICATION_TASK, queue: NOTIFICATION_QUEUE, input: { notificationId: row.id }, req });
      if (push) {
        const waitUntil = chosen.quietHours && !urgent ? quietUntil(new Date(), newsroomTimeZone()) : null;
        await queuePush(payload, row.id, waitUntil, req);
      }
    }
    return created;
  } catch (error) {
    req.payload.logger.warn({ err: error, msg: `Could not record a ${input.kind} notification.` });
    return 0;
  }
}

async function queuePush(payload: Payload, notificationId: Id, waitUntil: Date | null, req?: PayloadRequest) {
  const jobs = payload.jobs as unknown as { queue: (args: Record<string, unknown>) => Promise<unknown> };
  await jobs.queue({ task: DELIVER_PUSH_TASK, queue: NOTIFICATION_QUEUE, input: { notificationId }, ...(waitUntil ? { waitUntil } : {}), req });
}

/** Enabled accounts that are editors or administrators. */
export async function editorRecipients(req: PayloadRequest): Promise<Id[]> {
  const { docs } = await req.payload.find({ collection: "users", where: { and: [{ enabled: { equals: true } }, { role: { in: ["editor", "administrator"] } }] }, pagination: false, select: {}, ...system(req) });
  return docs.map((user) => user.id);
}

/** Enabled accounts linked to any of these People. */
export async function usersForPeople(req: PayloadRequest, personIds: readonly Id[]): Promise<Id[]> {
  if (!personIds.length) return [];
  const { docs } = await req.payload.find({ collection: "users", where: { and: [{ enabled: { equals: true } }, { linkedPerson: { in: [...personIds] } }] }, pagination: false, select: {}, ...system(req) });
  return docs.map((user) => user.id);
}

/* ------------------------------------------------------------------- delivery */

type Row = { id: Id; recipient?: unknown; kind?: string | null; story?: unknown; actor?: unknown; detail?: string | null; data?: unknown; emailState?: string | null; pushState?: string | null; readAt?: string | null; inbox?: boolean | null; createdAt?: string };

const digestItems = (data: unknown): DigestItem[] => (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items) ? ((data as { items: DigestItem[] }).items) : []);

/**
 * Headlines and actor names for a set of rows. `visibleTo` applies that
 * request's access (the inbox shows only headlines the reader may read);
 * without it the system reads (email delivery, which already went to a
 * participant).
 */
async function nameMaps(payload: Payload, rows: readonly Row[], visibleTo?: PayloadRequest) {
  const stories = [...new Set(rows.map((row) => relationId(row.story)).filter((id): id is Id => id !== null))];
  const actors = [...new Set(rows.map((row) => relationId(row.actor)).filter((id): id is Id => id !== null))];
  const [storyRows, actorRows] = await Promise.all([
    stories.length
      ? payload.find({ collection: "stories", where: { id: { in: stories } }, draft: true, pagination: false, depth: 0, select: { headline: true }, req: visibleTo, overrideAccess: !visibleTo }).catch(() => ({ docs: [] }))
      : { docs: [] },
    actors.length ? payload.find({ collection: "users", where: { id: { in: actors } }, pagination: false, select: { name: true }, ...system(visibleTo) }) : { docs: [] }
  ]);
  return {
    headlines: new Map((storyRows.docs as Array<{ id: Id; headline?: string | null }>).map((story) => [String(story.id), story.headline ?? null])),
    names: new Map((actorRows.docs as Array<{ id: Id; name?: string | null }>).map((user) => [String(user.id), user.name ?? null]))
  };
}

const factsFor = (row: Row, headlines: Map<string, string | null>, names: Map<string, string | null>): NotificationFacts => ({
  kind: row.kind as NotificationKind,
  actor: names.get(String(relationId(row.actor))) ?? null,
  story: headlines.get(String(relationId(row.story))) ?? null,
  detail: row.detail ?? null,
  items: digestItems(row.data),
  reminder: reminderFacts(row.data)
});

/** Where a notification without a story lands: the screen that can fix it. */
/**
 * Sends one notification's email and records the outcome. Without a transport
 * the notification stays in the inbox and is marked skipped; a send failure
 * throws so the job retries.
 */
export async function deliverNotification(payload: Payload, id: Id, options: { configured?: boolean; req?: PayloadRequest } = {}): Promise<"sent" | "skipped" | "gone"> {
  const found = await payload.find({ collection: "notifications", where: { id: { equals: id } }, limit: 1, ...system(options.req) });
  const row = found.docs[0] as Row | undefined;
  if (!row) return "gone";
  const setState = (emailState: "sent" | "failed" | "skipped") => payload.update({ collection: "notifications", id, data: { emailState }, ...system(options.req) });
  if (row.emailState !== "pending") return "skipped";
  const recipient = relationId(row.recipient);
  const user = recipient === null ? null : (await payload.find({ collection: "users", where: { and: [{ id: { equals: recipient } }, { enabled: { equals: true } }] }, limit: 1, select: { email: true }, ...system(options.req) })).docs[0];
  if (!user?.email || !(options.configured ?? emailConfigured())) {
    await setState("skipped");
    return "skipped";
  }
  const storyId = relationId(row.story);
  const [{ headlines, names }, brand] = await Promise.all([nameMaps(payload, [row]), emailBrand(payload, options.req)]);
  const admin = `${newsroomOrigin()}${payload.config.routes.admin}`;
  const kind = row.kind as NotificationKind;
  const link = `${admin}${notificationPath(kind, storyId, row.data) ?? ""}`;
  const message = notificationEmail(factsFor(row, headlines, names), link, {
    brand,
    dateline: emailDateline(row.createdAt ? new Date(row.createdAt) : new Date()),
    storyHref: (id) => `${admin}/collections/stories/${id}`,
    // Opens the bell's settings (`NotificationsBell`), where email choices live.
    settingsHref: `${admin}?notifications=settings`
  });
  await payload.sendEmail({ to: user.email, subject: message.subject, text: message.text, html: message.html });
  await setState("sent");
  return "sent";
}

export const deliverNotificationTask: TaskConfig = {
  slug: DELIVER_NOTIFICATION_TASK,
  label: "Email a notification",
  inputSchema: [{ name: "notificationId", type: "number", required: true }],
  retries: { attempts: 3, backoff: { type: "exponential", delay: 30_000 } },
  onFail: async ({ req, job }) => {
    const id = Number(((job as { input?: { notificationId?: unknown } }).input)?.notificationId);
    if (Number.isFinite(id)) await req.payload.update({ collection: "notifications", id, data: { emailState: "failed" }, ...system(req) }).catch(() => undefined);
  },
  handler: async ({ req, input }) => {
    await deliverNotification(req.payload, Number((input as { notificationId: number }).notificationId), { req });
    return { output: {} };
  }
};

/**
 * Sends one notification to the recipient's devices and records the outcome.
 * Something already read (in Byline, or while it waited) is not sent. Quiet
 * hours are checked again here, because a job can run later than it was queued.
 */
export async function deliverPush(payload: Payload, id: Id, options: { transport?: PushTransport; req?: PayloadRequest; now?: Date } = {}): Promise<"sent" | "skipped" | "deferred" | "gone"> {
  const found = await payload.find({ collection: "notifications", where: { id: { equals: id } }, limit: 1, ...system(options.req) });
  const row = found.docs[0] as Row | undefined;
  if (!row) return "gone";
  const setState = (pushState: "sent" | "skipped") => payload.update({ collection: "notifications", id, data: { pushState }, ...system(options.req) });
  if (row.pushState !== "pending") return "skipped";
  const recipient = relationId(row.recipient);
  const user = recipient === null ? null : (await payload.find({ collection: "users", where: { and: [{ id: { equals: recipient } }, { enabled: { equals: true } }] }, limit: 1, select: {}, ...system(options.req) })).docs[0];
  if (!user || row.readAt || !(options.transport || pushConfigured())) {
    await setState("skipped");
    return "skipped";
  }
  const now = options.now ?? new Date();
  const reminder = reminderFacts(row.data);
  if (!isUrgent({ kind: row.kind as NotificationKind, reminder })) {
    const chosen = (await preferencesFor(payload, [user.id], options.req)).get(String(user.id));
    const until = chosen?.quietHours ? quietUntil(now, newsroomTimeZone()) : null;
    if (until) {
      await queuePush(payload, id, until, options.req);
      return "deferred";
    }
  }
  // "Tomorrow" when it was raised may be "today" by the time it is sent.
  const due = (row.data as { reminder?: { due?: unknown } } | null | undefined)?.reminder?.due;
  let when = reminder?.when;
  if (reminder?.type === "deadline" && typeof due === "string") {
    const current = due.length > 10 && Date.parse(due) <= now.getTime() ? null : deadlineReminderWhen(due, now);
    if (!current) {
      await setState("skipped");
      return "skipped";
    }
    when = current;
  }
  const [devices, { headlines, names }, unread] = await Promise.all([
    devicesFor(payload, user.id, options.req),
    nameMaps(payload, [row]),
    payload.count({ collection: "notifications", where: { and: [{ recipient: { equals: user.id } }, { inbox: { equals: true } }, { readAt: { exists: false } }] }, ...system(options.req) })
  ]);
  const stored = factsFor(row, headlines, names);
  const facts = stored.reminder && when ? { ...stored, reminder: { ...stored.reminder, when } } : stored;
  const storyId = relationId(row.story);
  const admin = payload.config.routes.admin;
  const message = pushMessage(facts, { id: Number(row.id), storyId, path: `${admin}${notificationPath(facts.kind, storyId, row.data) ?? ""}`, unread: unread.totalDocs, data: row.data });
  // An appointment reminder is useless once the appointment has started.
  const sent = await sendToDevices(payload, devices, message, { ttlSeconds: facts.reminder ? 3600 : 86_400, urgent: isUrgent(facts), transport: options.transport, req: options.req });
  await setState(sent ? "sent" : "skipped");
  return sent ? "sent" : "skipped";
}

export const deliverPushTask: TaskConfig = {
  slug: DELIVER_PUSH_TASK,
  label: "Push a notification",
  inputSchema: [{ name: "notificationId", type: "number", required: true }],
  retries: { attempts: 2, backoff: { type: "exponential", delay: 30_000 } },
  onFail: async ({ req, job }) => {
    const id = Number(((job as { input?: { notificationId?: unknown } }).input)?.notificationId);
    if (Number.isFinite(id)) await req.payload.update({ collection: "notifications", id, data: { pushState: "failed" }, ...system(req) }).catch(() => undefined);
  },
  handler: async ({ req, input }) => {
    await deliverPush(req.payload, Number((input as { notificationId: number }).notificationId), { req });
    return { output: {} };
  }
};

/* ---------------------------------------------------------------------- inbox */

export type InboxItem = {
  id: number;
  /** Every notification this row stands for (repeats about one thing are shown once). */
  ids: number[];
  kind: NotificationKind;
  kicker: string;
  text: string;
  /** What opening it is for: "Review the story". */
  action: string;
  createdAt: string;
  readAt: string | null;
  storyId: number | null;
  href: string | null;
  items: DigestItem[];
  /** It asked for something that is not done yet. */
  waiting: boolean;
  /** It asked for something that has since been done, by anyone. */
  done: boolean;
  /** The Assignments row the person can still acknowledge from the inbox. */
  acknowledge: string | null;
};
export type InboxResponse = {
  unread: number;
  /** Still waiting on the person, however old or often read (newest first). */
  waiting: InboxItem[];
  /** The newest notifications, including the waiting ones. */
  items: InboxItem[];
  hasMore: boolean;
  emailConfigured: boolean;
};

/** The newest notifications the inbox reads for Updates; open work is found however old it is. */
const RECENT_SCAN = 200;

/** `tracked`: there is a record that says whether the work is done, not just whether the row was read. */
type Progress = { done: boolean; tracked: boolean; acknowledge: string | null };
type Doc = Record<string, unknown> & { id: Id };

/**
 * Where each thing a person was asked to do stands now, read from the record
 * itself. Only a yes/no leaves here, about the person's own notifications, so
 * it reads as the system. A kind with nothing to check (a failed job, being
 * added to a byline) is done once it has been read.
 */
async function progressFor(req: PayloadRequest, rows: readonly Row[]): Promise<Map<string, Progress>> {
  const { payload } = req;
  const data = (row: Row) => (row.data && typeof row.data === "object" ? row.data : {}) as Record<string, unknown>;
  const positiveId = (value: unknown) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);
  const ids = (values: Array<Id | null>) => [...new Set(values.filter((value): value is Id => value !== null))];
  const read = async (collection: "tasks" | "production-assignments" | "appointments" | "distribution-items" | "live-updates" | "story-plans", where: Where, needed: boolean): Promise<Doc[]> =>
    needed ? ((await payload.find({ collection, where, pagination: false, ...system(req) })).docs as unknown as Doc[]) : [];
  const byRecord = (source: string) => ids(rows.map((row) => { const key = assignmentKey(row.data); return key?.startsWith(`${source}-`) ? Number(key.slice(source.length + 1)) : null; }));
  const taskIds = byRecord("task"), productionIds = byRecord("production"), appointmentIds = byRecord("appointment");
  const distributionIds = ids(rows.map((row) => positiveId(data(row).distribution)));
  const liveIds = ids(rows.map((row) => positiveId(data(row).liveUpdateId)));
  const storyIds = ids(rows.map((row) => relationId(row.story)));
  const [tasks, production, appointments, distribution, live, plans, published, runs] = await Promise.all([
    read("tasks", { id: { in: taskIds } }, taskIds.length > 0),
    read("production-assignments", { id: { in: productionIds } }, productionIds.length > 0),
    read("appointments", { id: { in: appointmentIds } }, appointmentIds.length > 0),
    read("distribution-items", { id: { in: distributionIds } }, distributionIds.length > 0),
    read("live-updates", { id: { in: liveIds } }, liveIds.length > 0),
    read("story-plans", { story: { in: storyIds } }, storyIds.length > 0),
    storyIds.length ? payload.find({ collection: "stories", where: { and: [{ id: { in: storyIds } }, { _status: { equals: "published" } }] }, draft: false, pagination: false, select: { updatedAt: true }, ...system(req) }) : { docs: [] },
    storyIds.length ? payload.find({ collection: "review-runs", where: { and: [{ story: { in: storyIds } }, { status: { in: ["active", "routing-failed"] } }] }, pagination: false, ...system(req) }) : { docs: [] }
  ]);
  const index = (docs: readonly Doc[]) => new Map(docs.map((doc) => [String(doc.id), doc]));
  const records = { task: index(tasks), production: index(production), appointment: index(appointments), distribution: index(distribution), live: index(live) };
  const planByStory = new Map(plans.map((plan) => [String(relationId(plan.story)), plan]));
  const publishedAt = new Map((published.docs as Array<{ id: Id; updatedAt?: string }>).map((story) => [String(story.id), Date.parse(String(story.updatedAt))]));
  const openRuns = runs.docs as unknown as Array<{ story?: unknown; status?: string; steps?: unknown }>;
  const reviewers = new Map(openRuns.filter((run) => run.status === "active").map((run) => [String(relationId(run.story)), reviewerIds(Array.isArray(run.steps) ? (run.steps as never) : [])]));
  const unrouted = new Set(openRuns.filter((run) => run.status === "routing-failed").map((run) => String(relationId(run.story))));

  const result = new Map<string, Progress>();
  for (const row of rows) {
    const kind = row.kind as NotificationKind;
    const me = relationId(row.recipient);
    const story = String(relationId(row.story));
    // A story that was already public when the work was asked for (a rewrite) is not finished by that.
    const publishedSince = (publishedAt.get(story) ?? 0) > Date.parse(String(row.createdAt));
    const workflow = planByStory.get(story)?.workflow;
    const key = assignmentKey(row.data);
    let done = Boolean(row.readAt);
    let tracked = true;
    let acknowledge: string | null = null;
    if (key && kind !== "assignmentBlocked") {
      const [source, id] = key.split("-") as ["task" | "production" | "appointment", string];
      const record = records[source].get(id);
      const mine = relationIds(record?.assignees).some((assignee) => String(assignee) === String(me));
      done = !record || !mine || record.state === "completed" || ["completed", "cancelled", "done", "selected", "uploaded"].includes(String(record.status));
      if (!done && !relationIds(record?.acknowledgedBy).some((user) => String(user) === String(me))) acknowledge = key;
    } else if (key) {
      const [source, id] = key.split("-") as ["task" | "production" | "appointment", string];
      done = !records[source].get(id)?.blockedReason;
    } else if (kind === "liveDesk") {
      done = records.live.get(String(data(row).liveUpdateId))?.state !== "draft";
    } else if (kind === "readyForReview" && planByStory.has(story)) {
      const waitingOn = reviewers.get(story);
      done = workflow !== "editing" || (waitingOn !== undefined && !waitingOn.some((user) => String(user) === String(me)));
    } else if (kind === "storyReturned" && planByStory.has(story)) {
      done = workflow === "editing" || workflow === "ready" || publishedSince;
    } else if (kind === "reviewRouting" && planByStory.has(story)) {
      done = !unrouted.has(story) || workflow === "ready" || publishedSince;
    } else if (kind === "distributionApproval" && data(row).distribution) {
      const item = records.distribution.get(String(data(row).distribution));
      done = !item || item.state !== "ready" || Boolean(item.approvedAt);
    } else if (kind === "distributionAssignments" && data(row).distribution) {
      const item = records.distribution.get(String(data(row).distribution));
      done = !item || ["posted", "skipped"].includes(String(item.state)) || String(relationId(item.owner)) !== String(me);
    } else if (kind === "distributionFailures" && data(row).distribution) {
      done = records.distribution.get(String(data(row).distribution))?.state !== "failed";
    } else {
      tracked = false;
      if (kind === "storyAssignments") done = done || publishedSince;
    }
    result.set(String(row.id), { done, tracked, acknowledge });
  }
  return result;
}

/** Repeats about one thing (three desk updates, a task reassigned twice) become the newest row. */
function collapse(items: ReadonlyArray<InboxItem & { group: string }>): InboxItem[] {
  const seen = new Map<string, InboxItem>();
  for (const { group, ...item } of items) {
    const kept = seen.get(group);
    if (!kept) seen.set(group, item);
    else {
      kept.ids.push(...item.ids);
      if (!item.readAt) kept.readAt = null;
      // A live update still unpublished keeps the group waiting, whichever one is newest.
      if (item.waiting && !kept.waiting) Object.assign(kept, { waiting: true, done: false, href: item.href });
    }
  }
  return [...seen.values()];
}

/** The signed-in person's own notifications, newest first (the collection's read access is their own rows). */
export async function inbox(ctx: ScreenContext, options: { unreadOnly?: boolean; limit?: number } = {}): Promise<InboxResponse> {
  const { payload } = ctx.req;
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 100);
  const mine: Where[] = [{ recipient: { equals: ctx.user.id } }, { inbox: { equals: true } }];
  const unreadOnly: Where[] = options.unreadOnly ? [{ readAt: { exists: false } }] : [];
  const [page, asked, unread] = await Promise.all([
    payload.find({ collection: "notifications", where: { and: [...mine, ...unreadOnly] }, sort: "-createdAt", limit: RECENT_SCAN, depth: 0, req: ctx.req, overrideAccess: false }),
    // Everything that asked for something, so newer news never pushes open work out of sight.
    payload.find({ collection: "notifications", where: { and: [...mine, ...unreadOnly, { kind: { in: [...ACTION_KINDS] } }] }, pagination: false, depth: 0, req: ctx.req, overrideAccess: false }),
    payload.count({ collection: "notifications", where: { and: [...mine, { readAt: { exists: false } }] }, req: ctx.req, overrideAccess: false })
  ]);
  const found = new Map([...(page.docs as Row[]), ...(asked.docs as Row[])].map((row) => [String(row.id), row]));
  const rows = [...found.values()].filter((row) => isNotificationKind(row.kind)).sort((a, b) => Date.parse(String(b.createdAt)) - Date.parse(String(a.createdAt)));
  const asks = rows.filter((row) => asksForAction({ kind: row.kind as NotificationKind, reminder: reminderFacts(row.data) }));
  const [{ headlines, names }, progress] = await Promise.all([nameMaps(payload, rows, ctx.req), progressFor(ctx.req, asks)]);
  const admin = payload.config.routes.admin;
  const all = rows.map((row) => {
    const facts = factsFor(row, headlines, names);
    const storyId = relationId(row.story);
    const state = progress.get(String(row.id));
    const path = notificationPath(facts.kind, storyId, row.data);
    const item: InboxItem = {
      id: Number(row.id), ids: [Number(row.id)], kind: facts.kind, kicker: notificationKicker(facts), text: describeNotification(facts), action: notificationAction(facts),
      createdAt: String(row.createdAt), readAt: row.readAt ?? null, storyId: storyId === null ? null : Number(storyId),
      href: path === null ? null : `${admin}${path}`, items: facts.items ? [...facts.items] : [],
      waiting: state ? !state.done : false, done: state?.done ?? false, acknowledge: state?.acknowledge ?? null
    };
    return { ...item, group: notificationSubject(facts, { id: row.id, storyId, data: row.data }) };
  });
  const grouped = collapse(all);
  return {
    unread: unread.totalDocs,
    waiting: grouped.filter((item) => item.waiting),
    items: grouped.slice(0, limit),
    hasMore: grouped.length > limit || page.hasNextPage,
    emailConfigured: emailConfigured()
  };
}

/** Marks the person's own notifications read: the given ids, or all unread. Only ever their own rows. */
export async function markNotificationsRead(ctx: ScreenContext, selection: "all" | readonly number[]): Promise<{ unread: number }> {
  const { payload } = ctx.req;
  const unread = async () => (await payload.count({ collection: "notifications", where: { and: [{ recipient: { equals: ctx.user.id } }, { inbox: { equals: true } }, { readAt: { exists: false } }] }, req: ctx.req, overrideAccess: false })).totalDocs;
  const ids = selection === "all" ? null : selection.filter((id) => Number.isSafeInteger(id)).slice(0, RECENT_SCAN);
  if (ids && !ids.length) return { unread: await unread() };
  await payload.update({
    collection: "notifications", ...system(ctx.req),
    where: { and: [{ recipient: { equals: ctx.user.id } }, { readAt: { exists: false } }, ...(ids ? [{ id: { in: ids } }] : [])] },
    data: { readAt: ctx.now.toISOString() }
  });
  return { unread: await unread() };
}

/* ------------------------------------------------------------ publishing failures */

/** Wraps a task so that a final failure tells the editors; the task's own `onFail` still runs. */
export function withFailureNotice(task: TaskConfig, label: string): TaskConfig {
  return {
    ...task,
    onFail: async (args) => {
      await task.onFail?.(args);
      const { req, job } = args;
      await notify(req, { kind: "publishingFailures", recipients: await editorRecipients(req), detail: label, actor: null, dedupe: `failure:${task.slug}:${String((job as { id?: unknown }).id ?? "")}` });
    }
  };
}

/* ------------------------------------------------------------------- reminders */

type ReminderTarget = "story" | "task" | "production" | "appointment";
export type ReminderJobInput = { reminderTarget: ReminderTarget; recordId: number; expectedAt: string };

const REMINDER_TARGETS = new Set<ReminderTarget>(["story", "task", "production", "appointment"]);
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function instant(value: unknown): string | null {
  if (typeof value !== "string" && !(value instanceof Date)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function reminderInput(value: unknown): ReminderJobInput | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const target = row.reminderTarget;
  const recordId = Number(row.recordId);
  if (!REMINDER_TARGETS.has(target as ReminderTarget) || !Number.isSafeInteger(recordId) || recordId <= 0 || typeof row.expectedAt !== "string" || !row.expectedAt) return null;
  return { reminderTarget: target as ReminderTarget, recordId, expectedAt: row.expectedAt };
}

/**
 * Queue a future reminder without making an editorial save depend on the jobs
 * table. Jobs deliberately re-check the live record when they run, so moving a
 * deadline or completing work makes an older queued reminder a harmless no-op.
 */
async function queueReminder(req: PayloadRequest, input: ReminderJobInput, waitUntil: Date) {
  if (req.context?.bylineImport === true || req.context?.bylineSuppressNotifications === true) return;
  if (!Number.isFinite(waitUntil.getTime()) || waitUntil.getTime() <= Date.now()) return;
  try {
    const jobs = req.payload.jobs as unknown as { queue: (args: Record<string, unknown>) => Promise<unknown> };
    await jobs.queue({ task: DUE_DIGEST_TASK, queue: NOTIFICATION_QUEUE, input, waitUntil, req });
  } catch (error) {
    req.payload.logger.warn({ err: error, msg: `Could not queue ${input.reminderTarget} reminder.` });
  }
}

export async function scheduleTaskDueReminder(req: PayloadRequest, doc: Record<string, unknown>) {
  const expectedAt = instant(doc.due);
  const recordId = Number(doc.id);
  if (!expectedAt || !Number.isSafeInteger(recordId) || doc.state === "completed") return;
  await queueReminder(req, { reminderTarget: "task", recordId, expectedAt }, new Date(Date.parse(expectedAt) - DAY_MS));
}

export async function scheduleProductionDueReminder(req: PayloadRequest, doc: Record<string, unknown>) {
  const expectedAt = instant(doc.deadline);
  const recordId = Number(doc.id);
  if (!expectedAt || !Number.isSafeInteger(recordId) || doc.status === "done") return;
  await queueReminder(req, { reminderTarget: "production", recordId, expectedAt }, new Date(Date.parse(expectedAt) - DAY_MS));
}

export async function scheduleAppointmentReminder(req: PayloadRequest, doc: Record<string, unknown>) {
  const expectedAt = instant(doc.startAt);
  const recordId = Number(doc.id);
  if (!expectedAt || !Number.isSafeInteger(recordId) || doc.scheduleMode !== "exact" || doc.status === "completed" || doc.status === "cancelled") return;
  await queueReminder(req, { reminderTarget: "appointment", recordId, expectedAt }, new Date(Date.parse(expectedAt) - HOUR_MS));
}

export async function scheduleStoryDeadlineReminder(req: PayloadRequest, doc: Record<string, unknown>) {
  const deadline = typeof doc.deadline === "string" ? doc.deadline.trim() : "";
  const recordId = Number(doc.id);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(deadline) || !Number.isSafeInteger(recordId) || ACTIVE_PLAN_STAGES_EXCLUDED.includes(String(doc.workflow))) return;
  const reminderDay = addDays(deadline, -1);
  const waitUntil = new Date(localToInstant(`${reminderDay}T16:00`, newsroomTimeZone()));
  await queueReminder(req, { reminderTarget: "story", recordId, expectedAt: deadline }, waitUntil);
}

function deadlineReminderWhen(expectedAt: string, now: Date, timeZone = newsroomTimeZone()): "today" | "tomorrow" | null {
  const dueDay = /^\d{4}-\d{2}-\d{2}$/.test(expectedAt) ? expectedAt : localDay(expectedAt, timeZone);
  const today = localDay(now, timeZone);
  if (dueDay === today) return "today";
  if (dueDay === addDays(today, 1)) return "tomorrow";
  return null;
}

function appointmentReminderWhen(expectedAt: string, now: Date): `in ${number} minutes` | "in 1 hour" | null {
  const remaining = Date.parse(expectedAt) - now.getTime();
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  const minutes = Math.ceil(remaining / 60_000);
  if (minutes > 120) return null;
  if (minutes >= 55 && minutes <= 65) return "in 1 hour";
  return `in ${minutes} minutes`;
}

/** Run one future reminder after proving its original fact is still current. */
export async function sendReminder(req: PayloadRequest, input: ReminderJobInput, now = new Date()): Promise<number> {
  const { payload } = req;
  const dedupe = `reminder:${input.reminderTarget}:${input.recordId}:${input.expectedAt}`;

  if (input.reminderTarget === "task") {
    const doc = await payload.findByID({ collection: "tasks", id: input.recordId, depth: 0, overrideAccess: true, req, disableErrors: true });
    if (!doc || doc.state === "completed" || instant(doc.due) !== input.expectedAt) return 0;
    const when = deadlineReminderWhen(input.expectedAt, now);
    if (!when || Date.parse(input.expectedAt) <= now.getTime()) return 0;
    return notify(req, {
      kind: "dueDigest", recipients: relationIds(doc.assignees), story: doc.story, detail: doc.title, actor: null, dedupe,
      data: { reminder: { type: "deadline", target: "task", when, due: input.expectedAt } }
    });
  }

  if (input.reminderTarget === "production") {
    const doc = await payload.findByID({ collection: "production-assignments", id: input.recordId, depth: 0, overrideAccess: true, req, disableErrors: true });
    if (!doc || doc.status === "done" || instant(doc.deadline) !== input.expectedAt) return 0;
    const when = deadlineReminderWhen(input.expectedAt, now);
    if (!when || Date.parse(input.expectedAt) <= now.getTime()) return 0;
    return notify(req, {
      kind: "dueDigest", recipients: relationIds(doc.assignees), story: doc.story, detail: doc.title, actor: null, dedupe,
      data: { reminder: { type: "deadline", target: "production", when, due: input.expectedAt } }
    });
  }

  if (input.reminderTarget === "appointment") {
    const doc = await payload.findByID({ collection: "appointments", id: input.recordId, depth: 0, overrideAccess: true, req, disableErrors: true });
    if (!doc || doc.scheduleMode !== "exact" || doc.status === "completed" || doc.status === "cancelled" || instant(doc.startAt) !== input.expectedAt) return 0;
    const when = appointmentReminderWhen(input.expectedAt, now);
    if (!when) return 0;
    return notify(req, {
      kind: "appointments", recipients: relationIds(doc.assignees), story: doc.story, detail: doc.title, actor: null, dedupe,
      data: { reminder: { type: "appointment", target: "appointment", when } }
    });
  }

  const plan = await payload.findByID({ collection: "story-plans", id: input.recordId, depth: 0, overrideAccess: true, req, disableErrors: true });
  if (!plan || plan.deadline !== input.expectedAt || ACTIVE_PLAN_STAGES_EXCLUDED.includes(String(plan.workflow))) return 0;
  const when = deadlineReminderWhen(input.expectedAt, now);
  if (!when) return 0;
  const storyId = relationId(plan.story);
  if (storyId === null) return 0;
  const published = await payload.find({
    collection: "stories",
    where: { and: [{ id: { equals: storyId } }, { _status: { equals: "published" } }] },
    draft: false,
    limit: 1,
    select: {},
    ...system(req)
  });
  if (published.docs.length) return 0;
  return notify(req, {
    kind: "dueDigest",
    recipients: [...(relationId(plan.editor) !== null ? [plan.editor] : []), ...(await usersForPeople(req, relationIds(plan.contributors)))],
    story: storyId,
    actor: null,
    dedupe,
    data: { reminder: { type: "deadline", target: "story", when, due: input.expectedAt } }
  });
}

/* --------------------------------------------------------------------- digest */

const ACTIVE_PLAN_STAGES_EXCLUDED = ["ready", "on-hold", "dropped"];

/** What is due for one person by the end of `today` (their newsroom day): open tasks, media work, today's appointments, their story deadlines. */
export async function dueItemsFor(payload: Payload, user: Pick<NewsroomUser, "id" | "linkedPerson">, today: string, timeZone: string, req?: PayloadRequest): Promise<DigestItem[]> {
  const dayStart = localToInstant(`${today}T00:00`, timeZone);
  const dayEnd = localToInstant(`${addDays(today, 1)}T00:00`, timeZone);
  const mine = { assignees: { equals: user.id } };
  const opts = { pagination: false as const, ...system(req) };
  const person = relationId(user.linkedPerson);
  const [tasks, production, exact, windows, planned] = await Promise.all([
    payload.find({ collection: "tasks", where: { and: [mine, { state: { equals: "open" } }, { due: { less_than: dayEnd } }] }, ...opts }),
    payload.find({ collection: "production-assignments", where: { and: [mine, { status: { not_equals: "done" } }, { deadline: { less_than: dayEnd } }] }, ...opts }),
    payload.find({ collection: "appointments", where: { and: [mine, { status: { not_in: ["completed", "cancelled"] } }, { scheduleMode: { equals: "exact" } }, { startAt: { greater_than_equal: dayStart } }, { startAt: { less_than: dayEnd } }] }, ...opts }),
    payload.find({ collection: "appointments", where: { and: [mine, { status: { not_in: ["completed", "cancelled"] } }, { scheduleMode: { equals: "window" } }, { windowStart: { less_than_equal: today } }] }, ...opts }),
    payload.find({ collection: "story-plans", where: { and: [{ deadline: { less_than_equal: today } }, { workflow: { not_in: ACTIVE_PLAN_STAGES_EXCLUDED } }, { or: [{ editor: { equals: user.id } }, ...(person !== null ? [{ contributors: { equals: person } }] : [])] }] }, ...opts })
  ]);
  const planStories = planned.docs.map((plan) => relationId(plan.story)).filter((id): id is Id => id !== null);
  const [published, headlines] = planStories.length
    ? await Promise.all([
        payload.find({ collection: "stories", where: { and: [{ id: { in: planStories } }, { _status: { equals: "published" } }] }, draft: false, select: {}, ...opts }),
        payload.find({ collection: "stories", where: { id: { in: planStories } }, draft: true, select: { headline: true }, ...opts })
      ])
    : [{ docs: [] }, { docs: [] }];
  const live = new Set((published.docs as Array<{ id: Id }>).map((story) => String(story.id)));
  const title = new Map((headlines.docs as Array<{ id: Id; headline?: string | null }>).map((story) => [String(story.id), story.headline || "Untitled story"]));
  const when = (instant: string | null | undefined) => (instant ? (localDay(instant, timeZone) < today ? "overdue" : "today") : "today");
  const items: DigestItem[] = [
    ...tasks.docs.map((task) => ({ type: "task" as const, title: String(task.title), storyId: Number(relationId(task.story)) || null, when: when(task.due) })),
    ...production.docs.map((work) => ({ type: "production" as const, title: String(work.title), storyId: Number(relationId(work.story)) || null, when: when(work.deadline) })),
    ...[...exact.docs, ...windows.docs.filter((appointment) => !appointment.windowEnd || appointment.windowEnd >= today)].map((appointment) => ({ type: "appointment" as const, title: String(appointment.title), storyId: Number(relationId(appointment.story)) || null, when: "today" })),
    ...planned.docs.filter((plan) => !live.has(String(relationId(plan.story)))).map((plan) => ({ type: "deadline" as const, title: title.get(String(relationId(plan.story))) ?? "Untitled story", storyId: Number(relationId(plan.story)) || null, when: String(plan.deadline) < today ? "overdue" : "today" }))
  ];
  return items.slice(0, DIGEST_LIMIT);
}

/** Sends the daily digest to everyone who has it on and has something due, then prunes old notices. */
export async function sendDueDigests(req: PayloadRequest, now = new Date(), timeZone = newsroomTimeZone()): Promise<{ sent: number; pruned: number }> {
  const { payload } = req;
  const today = localDay(now, timeZone);
  const { docs: users } = await payload.find({ collection: "users", where: { enabled: { equals: true } }, pagination: false, select: { linkedPerson: true, role: true }, ...system(req) });
  const preferences = await preferencesFor(payload, users.map((user) => user.id), req);
  let sent = 0;
  for (const user of users) {
    const chosen = preferences.get(String(user.id)) ?? resolveNotificationPreferences(undefined);
    if (!chosen.inApp.dueDigest && !chosen.email.dueDigest) continue;
    const items = await dueItemsFor(payload, { id: user.id, linkedPerson: relationId(user.linkedPerson) }, today, timeZone, req);
    if (!items.length) continue;
    sent += await notify(req, { kind: "dueDigest", recipients: [user.id], actor: null, data: { items }, dedupe: `digest:${today}` });
  }
  const cutoff = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const expired: Where = { or: [{ and: [{ readAt: { exists: true } }, { createdAt: { less_than: cutoff(RETENTION_DAYS) } }] }, { createdAt: { less_than: cutoff(RETENTION_DAYS * 2) } }] };
  // Work that is still open outlives the window: it stays under "Waiting on you" until it is done.
  const old = await payload.find({ collection: "notifications", where: { and: [expired, { inbox: { equals: true } }, { kind: { in: [...ACTION_KINDS] } }] }, pagination: false, ...system(req) });
  const progress = await progressFor(req, (old.docs as Row[]).filter((row) => asksForAction({ kind: row.kind as NotificationKind, reminder: reminderFacts(row.data) })));
  const open = [...progress].filter(([, state]) => state.tracked && !state.done).map(([id]) => Number(id));
  const pruned = await payload.delete({ collection: "notifications", ...system(req), where: open.length ? { and: [expired, { id: { not_in: open } }] } : expired });
  return { sent, pruned: pruned.docs.length };
}

export const sendDueDigestTask: TaskConfig = {
  slug: DUE_DIGEST_TASK,
  label: "Send due digest or reminder",
  // Scheduled jobs have no input and send the 7 a.m. digest. One-time deadline/appointment
  // reminders reuse this task with waitUntil so no additional Payload task enum is needed.
  inputSchema: [
    { name: "reminderTarget", type: "select", options: ["story", "task", "production", "appointment"] },
    { name: "recordId", type: "number" },
    { name: "expectedAt", type: "text" }
  ],
  schedule: [{ cron: "0 0 7 * * *", queue: NOTIFICATION_QUEUE }],
  concurrency: { key: () => "due-digest", exclusive: true },
  handler: async ({ req, input }) => {
    const reminder = reminderInput(input);
    if (reminder) await sendReminder(req, reminder);
    else await sendDueDigests(req);
    return { output: {} };
  }
};

