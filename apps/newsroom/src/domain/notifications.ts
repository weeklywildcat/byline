/**
 * Newsroom notifications: what can notify someone, how a person chooses to
 * hear about it, and how each one reads. Pure; the Payload side is
 * `newsroom/notifications.ts`.
 *
 * Carries forward the WordPress notification defaults and adds Payload-native
 * newsroom workflows. Every known notification is on by default. A notification carries
 * only stable references (story, actor, a short detail); the headline and the
 * actor's name are resolved when it is shown or sent, so a renamed story never
 * leaves a stale title behind and nothing private is copied into the message.
 */

import { addDays, instantToLocal, localToInstant } from "./dates";
import { DEFAULT_EMAIL_BRAND, renderEmail, type EmailBrand, type EmailDetail } from "./email-layout";

export const NOTIFICATION_KINDS = [
  "storyAssignments", "readyForReview", "storyReturned", "mediaAssignments", "highPriorityTasks", "appointments", "publishingFailures", "dueDigest",
  "transcriptReady", "distributionAssignments", "distributionApproval", "distributionFailures", "frontPageFailures",
  "reviewComplete", "reviewRouting", "taskAssignments", "liveDesk", "assignmentBlocked", "storyPublished",
  "mentions", "suggestions", "suggestionDecisions"
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const NOTIFICATION_LABELS: Record<NotificationKind, { label: string; description: string }> = {
  storyAssignments: { label: "Story assignments", description: "You are made a story's editor or added to its byline." },
  readyForReview: { label: "Reviews", description: "A story is sent to you, or to a review queue you are in." },
  storyReturned: { label: "Changes requested", description: "An editor asks for changes on a story you wrote." },
  mediaAssignments: { label: "Media assignments", description: "You are assigned photo, graphic, video or audio work." },
  highPriorityTasks: { label: "High-priority tasks", description: "A high or urgent task is assigned to you." },
  appointments: { label: "Appointments & reminders", description: "You are assigned an interview or appointment, and reminded before exact-time appointments." },
  publishingFailures: { label: "Publishing failures", description: "Editors only: public snapshot or media preparation failed." },
  dueDigest: { label: "Deadlines & due digest", description: "A morning summary of due work, plus reminders before story, task and media deadlines." },
  transcriptReady: { label: "Transcripts", description: "A recording you uploaded has been transcribed." },
  distributionAssignments: { label: "Distribution assignments", description: "You are made the owner of a story's social or newsletter distribution." },
  distributionApproval: { label: "Distribution approval", description: "Editors only: a distribution draft is waiting for your approval." },
  distributionFailures: { label: "Distribution failures", description: "A distribution you own (or edit) failed." },
  frontPageFailures: { label: "Front Page failures", description: "Editors only: a scheduled homepage change could not be activated." },
  reviewComplete: { label: "Review complete", description: "A story you wrote finished review and is ready." },
  reviewRouting: { label: "Review routing problems", description: "Editors only: a story could not be sent for review because no reviewer was found." },
  taskAssignments: { label: "Task assignments", description: "Someone else assigns you a task, on a story, a Project or the newsroom." },
  liveDesk: { label: "Live desk", description: "A live update is waiting for you to publish it." },
  assignmentBlocked: { label: "Blocked work", description: "Work you asked for or edit is stuck and someone says why." },
  storyPublished: { label: "Published stories", description: "A story you wrote goes live." },
  mentions: { label: "Mentions", description: "Someone mentions you in a comment on a story." },
  suggestions: { label: "Suggested changes", description: "Someone suggests changes to a story you write or edit, or proposes an alternative draft." },
  suggestionDecisions: { label: "Your suggestions", description: "Changes you suggested are accepted or turned down." }
};

export type NotificationChannel = "inApp" | "email" | "push";
export type NotificationPreferences = Record<NotificationChannel, Record<NotificationKind, boolean>> & {
  /** Hold non-urgent pushes overnight (`QUIET_HOURS`, newsroom time) until morning. */
  quietHours: boolean;
};

/** The Payload Preferences key; the account's own settings, never a Users field. */
export const NOTIFICATION_PREFERENCES_KEY = "byline:notifications:preferences:v1";

const allOn = (): Record<NotificationKind, boolean> => Object.fromEntries(NOTIFICATION_KINDS.map((kind) => [kind, true])) as Record<NotificationKind, boolean>;
export const defaultNotificationPreferences = (): NotificationPreferences => ({ inApp: allOn(), email: allOn(), push: allOn(), quietHours: true });

/** A stored value, tolerant of anything: unknown keys are dropped, only explicit `false` turns a kind off. */
export function resolveNotificationPreferences(value: unknown): NotificationPreferences {
  const preferences = defaultNotificationPreferences();
  if (!value || typeof value !== "object") return preferences;
  if ((value as Record<string, unknown>).quietHours === false) preferences.quietHours = false;
  for (const channel of ["inApp", "email", "push"] as const) {
    const stored = (value as Record<string, unknown>)[channel];
    if (!stored || typeof stored !== "object") continue;
    for (const kind of NOTIFICATION_KINDS) if ((stored as Record<string, unknown>)[kind] === false) preferences[channel][kind] = false;
  }
  return preferences;
}

export function isNotificationKind(value: unknown): value is NotificationKind {
  return typeof value === "string" && (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

export type DigestItem = { type: "task" | "production" | "appointment" | "deadline"; title: string; storyId: number | null; when: string };

export type ReminderWhen = "today" | "tomorrow" | "in 1 hour" | `in ${number} minutes`;

export type ReminderFacts = {
  type: "deadline" | "appointment";
  target: "story" | "task" | "production" | "appointment";
  when: ReminderWhen;
};

export type NotificationFacts = {
  kind: NotificationKind;
  actor: string | null;
  story: string | null;
  detail: string | null;
  items?: readonly DigestItem[];
  reminder?: ReminderFacts | null;
};

const REMINDER_TYPES = new Set<ReminderFacts["type"]>(["deadline", "appointment"]);
const REMINDER_TARGETS = new Set<ReminderFacts["target"]>(["story", "task", "production", "appointment"]);
const STATIC_REMINDER_WHEN = new Set<ReminderFacts["when"]>(["today", "tomorrow", "in 1 hour"]);

function isReminderWhen(value: unknown): value is ReminderWhen {
  return typeof value === "string" && (STATIC_REMINDER_WHEN.has(value as ReminderWhen) || /^in [1-9]\d{0,2} minutes$/.test(value));
}

/** Stored notification JSON is private but still normalized before it becomes copy or HTML. */
export function reminderFacts(value: unknown): ReminderFacts | null {
  if (!value || typeof value !== "object") return null;
  const candidate = (value as { reminder?: unknown }).reminder;
  if (!candidate || typeof candidate !== "object") return null;
  const { type, target, when } = candidate as Record<string, unknown>;
  if (!REMINDER_TYPES.has(type as ReminderFacts["type"]) || !REMINDER_TARGETS.has(target as ReminderFacts["target"]) || !isReminderWhen(when)) return null;
  return { type: type as ReminderFacts["type"], target: target as ReminderFacts["target"], when };
}

const who = (facts: NotificationFacts) => facts.actor ?? "Someone";
const quoted = (facts: NotificationFacts) => (facts.story ? `“${facts.story}”` : "a story");

/** One sentence for the inbox row and the email subject. */
export function describeNotification(facts: NotificationFacts): string {
  switch (facts.kind) {
    case "storyAssignments":
      return facts.detail === "editor" ? `${who(facts)} made you the editor of ${quoted(facts)}` : `${who(facts)} added you to the byline of ${quoted(facts)}`;
    case "readyForReview":
      return `${quoted(facts)} is ready for ${facts.detail ? `${facts.detail} review` : "your review"}`.replace(/^./, (letter) => letter.toUpperCase());
    case "storyReturned":
      return `${who(facts)} requested changes on ${quoted(facts)}`;
    case "mediaAssignments":
      return `${who(facts)} assigned you ${facts.detail ? `“${facts.detail}”` : "media work"} on ${quoted(facts)}`;
    case "highPriorityTasks":
      return `${who(facts)} gave you a high-priority task${facts.detail ? `: ${facts.detail}` : ""}`;
    case "taskAssignments":
      return `${who(facts)} assigned you a task${facts.detail ? `: ${facts.detail}` : ""}`;
    case "appointments":
      if (facts.reminder?.type === "appointment") return `${facts.detail ? `“${facts.detail}”` : "Your appointment"} starts ${facts.reminder.when}`;
      return `${who(facts)} assigned you an appointment${facts.detail ? `: ${facts.detail}` : ""}`;
    case "publishingFailures":
      return `${facts.detail ?? "Publishing"} failed`;
    case "transcriptReady":
      return `The transcript of ${facts.detail ? `“${facts.detail}”` : "your recording"} is ready`;
    case "distributionAssignments":
      return `${who(facts)} made you the owner of ${facts.detail ?? "a distribution"} for ${quoted(facts)}`;
    case "distributionApproval":
      return `${who(facts)} asked you to approve ${facts.detail ?? "a distribution"} for ${quoted(facts)}`;
    case "distributionFailures":
      return `${facts.detail ?? "A distribution"} for ${quoted(facts)} failed`;
    case "reviewComplete":
      return `${quoted(facts)} finished review and is ready`.replace(/^./, (letter) => letter.toUpperCase());
    case "reviewRouting":
      return `${quoted(facts)} couldn't be sent for review${facts.detail ? `: ${facts.detail}` : ""}`.replace(/^./, (letter) => letter.toUpperCase());
    case "frontPageFailures":
      return `A scheduled homepage change could not be activated${facts.detail ? `: ${facts.detail}` : ""}`;
    case "liveDesk":
      return `${who(facts)} sent a live update to the desk for ${quoted(facts)}`;
    case "assignmentBlocked":
      return `${who(facts)} is blocked on ${facts.detail ? `“${facts.detail}”` : "their work"}`;
    case "mentions":
      return `${who(facts)} mentioned you in a comment on ${quoted(facts)}`;
    case "suggestions":
      return facts.detail ? `${who(facts)} proposed “${facts.detail}” for ${quoted(facts)}` : `${who(facts)} suggested changes to ${quoted(facts)}`;
    case "suggestionDecisions":
      return `${who(facts)} ${facts.detail === "rejected" ? "turned down" : facts.detail === "mixed" ? "decided on" : "accepted"} changes you suggested to ${quoted(facts)}`;
    case "storyPublished":
      return `${quoted(facts)} is published`.replace(/^./, (letter) => letter.toUpperCase());
    case "dueDigest": {
      if (facts.reminder?.type === "deadline") {
        const subject = facts.detail ? `“${facts.detail}”` : facts.story ? `“${facts.story}”` : "Your work";
        return `${subject} is due ${facts.reminder.when}`;
      }
      const count = facts.items?.length ?? 0;
      return count === 1 ? "1 item is due today or overdue" : `${count} items are due today or overdue`;
    }
  }
}

export const DIGEST_LIMIT = 25;
const TYPE_LABEL: Record<DigestItem["type"], string> = { task: "Task", production: "Media", appointment: "Appointment", deadline: "Story deadline" };
export const digestLine = (item: DigestItem) => `${TYPE_LABEL[item.type]}: ${item.title} (${item.when})`;

type EmailCopy = { kicker: string; lead: string; action: string; alert?: boolean };

/** What each notification means for the person and the one thing to do next. */
function emailCopy(facts: NotificationFacts): EmailCopy {
  if (facts.reminder?.type === "appointment") return { kicker: "Reminder", lead: `It starts ${facts.reminder.when}. The time, place and who you're meeting are on the story.`, action: "See the details" };
  if (facts.reminder?.type === "deadline") return { kicker: "Deadline", lead: `It's due ${facts.reminder.when}. If it won't be ready, tell your editor now rather than at the deadline.`, action: facts.reminder.target === "story" ? "Open the story" : "Open the assignment" };
  switch (facts.kind) {
    case "storyAssignments":
      return facts.detail === "editor"
        ? { kicker: "Assignment", lead: "You're the story's editor now. Check the plan, the deadline and who's on it.", action: "Open the story" }
        : { kicker: "Assignment", lead: "You're on the byline. The plan, deadline and your part of the work are on the story.", action: "Open the story" };
    case "readyForReview":
      return { kicker: "Ready for review", lead: "It's waiting on you. Read it through, then approve it or send it back with notes.", action: "Review the story" };
    case "storyReturned":
      return { kicker: "Changes requested", lead: "Your editor sent it back. Their notes are on the story; make the changes and send it in again.", action: "See what to change" };
    case "mediaAssignments":
      return { kicker: "Assignment", lead: "The brief, the deadline and where the work goes are on the story.", action: "Open the assignment" };
    case "highPriorityTasks":
      return { kicker: "Priority work", lead: "It's marked high priority, so it should come before your other work.", action: "Open the task" };
    case "taskAssignments":
      return { kicker: "Assignment", lead: "It's in your Assignments. Acknowledge it so whoever asked knows you've got it.", action: "Open your assignments" };
    case "appointments":
      return { kicker: "Schedule", lead: "The time, place and who you're meeting are on the story. Add it to your calendar.", action: "See the details" };
    case "publishingFailures":
      return { kicker: "Attention needed", lead: "The public site didn't update. Byline shows what failed and lets you try again.", action: "See what failed", alert: true };
    case "transcriptReady":
      return { kicker: "Reporting", lead: "Read it through, check names and spellings against your notes, and pull your quotes.", action: "Read the transcript" };
    case "distributionAssignments":
      return { kicker: "Distribution", lead: "You own it now: write the posts, pick the timing and send it for approval.", action: "Open distribution" };
    case "distributionApproval":
      return { kicker: "Approval needed", lead: "Check the copy and the timing, then approve it or send it back.", action: "Review the draft" };
    case "distributionFailures":
      return { kicker: "Attention needed", lead: "It didn't go out. Byline shows the error and lets you try again.", action: "See what went wrong", alert: true };
    case "frontPageFailures":
      return { kicker: "Attention needed", lead: "The homepage is still showing the previous lineup. Check the scheduled change and publish it again.", action: "Open Front Page", alert: true };
    case "reviewComplete":
      return { kicker: "Review complete", lead: "It passed review. Check the final version before it's published.", action: "Open the story" };
    case "reviewRouting":
      return { kicker: "Attention needed", lead: "No reviewer could be found, so the story is waiting. Assign a reviewer or check the review workflow.", action: "Open the story", alert: true };
    case "liveDesk":
      return { kicker: "Live desk", lead: "Coverage is waiting on you. Check the update, then publish it or edit it first.", action: "Check the update", alert: true };
    case "assignmentBlocked":
      return { kicker: "Blocked", lead: "Their reason is on the assignment. Unblock it or give the work to someone else.", action: "See why" };
    case "mentions":
      return { kicker: "Mention", lead: "Read the comment where it was made, and answer there.", action: "Open the comment" };
    case "suggestions":
      return { kicker: "Suggested changes", lead: "Look them over in the draft: accept what works, turn down what doesn't, or answer with a question.", action: "See the changes" };
    case "suggestionDecisions":
      return { kicker: "Your suggestions", lead: "See what was decided in the draft, with any note that came with it.", action: "Open the story" };
    case "storyPublished":
      return { kicker: "Published", lead: "Readers can see it now. Check how it looks and share it.", action: "Open the story" };
    case "dueDigest":
      return { kicker: "Morning briefing", lead: "Here's what's due today and anything that's slipped. Overdue work comes first.", action: "Open Byline" };
  }
}

/** The facts worth a second look, without repeating the headline word for word. */
function emailDetails(facts: NotificationFacts): EmailDetail[] {
  const details: EmailDetail[] = [];
  if (facts.story) details.push({ label: "Story", value: facts.story });
  const detailLabel: Partial<Record<NotificationKind, string>> = {
    mediaAssignments: "Assignment", highPriorityTasks: "Task", taskAssignments: "Task", appointments: "Appointment", transcriptReady: "Recording",
    readyForReview: "Stage", distributionAssignments: "Channel", distributionApproval: "Channel", distributionFailures: "Channel",
    publishingFailures: "What failed", frontPageFailures: "Problem", reviewRouting: "Problem", assignmentBlocked: "Blocked work"
  };
  const label = facts.reminder?.type === "deadline" ? (facts.reminder.target === "story" ? null : "Assignment") : detailLabel[facts.kind];
  if (label && facts.detail) details.push({ label, value: facts.detail });
  if (facts.reminder) details.push({ label: facts.reminder.type === "appointment" ? "Starts" : "Due", value: facts.reminder.when.replace(/^./, (letter) => letter.toUpperCase()) });
  const actorLabel: Partial<Record<NotificationKind, string>> = {
    storyAssignments: "Assigned by", storyReturned: "Editor", mediaAssignments: "Assigned by", highPriorityTasks: "Assigned by", taskAssignments: "Assigned by",
    appointments: "Assigned by", distributionAssignments: "Assigned by", distributionApproval: "Asked by", liveDesk: "Sent by", assignmentBlocked: "Blocked for"
  };
  if (facts.actor && !facts.reminder && actorLabel[facts.kind]) details.push({ label: actorLabel[facts.kind]!, value: facts.actor });
  return details;
}

export type NotificationEmailOptions = {
  brand?: EmailBrand;
  /** A story's address in the newsroom, for digest items. */
  storyHref?: (storyId: number) => string;
  /** Where a person changes what they receive. */
  settingsHref?: string | null;
  /** The send date, already formatted for the masthead. */
  dateline?: string | null;
};

/** Subject, plain text and HTML for one notification, in the shared Byline email layout. */
export function notificationEmail(facts: NotificationFacts, link: string, options: NotificationEmailOptions = {}): { subject: string; text: string; html: string } {
  const subject = describeNotification(facts);
  const copy = emailCopy(facts);
  const digest = facts.kind === "dueDigest" && !facts.reminder;
  const items = digest ? (facts.items ?? []) : [];
  const toItem = (item: DigestItem) => ({ title: item.title, meta: `${TYPE_LABEL[item.type]} · ${item.when === "overdue" ? "Overdue" : "Due today"}`, href: item.storyId !== null && options.storyHref ? options.storyHref(item.storyId) : null });
  const overdue = items.filter((item) => item.when === "overdue");
  const today = items.filter((item) => item.when !== "overdue");
  const label = NOTIFICATION_LABELS[facts.kind].label;
  const { html, text } = renderEmail({
    brand: options.brand ?? DEFAULT_EMAIL_BRAND,
    dateline: options.dateline,
    preheader: digest ? (overdue.length ? `${overdue.length} overdue, ${today.length} due today.` : copy.lead) : copy.lead,
    kicker: copy.kicker,
    tone: copy.alert ? "alert" : "default",
    title: subject,
    lead: copy.lead,
    // A fact the headline already states is not repeated underneath it.
    details: digest ? [] : emailDetails(facts).filter((detail) => !subject.toLowerCase().includes(detail.value.toLowerCase())),
    sections: digest ? [{ heading: "Overdue", tone: "alert", items: overdue.map(toItem) }, { heading: "Due today", items: today.map(toItem) }] : [],
    action: { label: copy.action, href: link },
    reason: `You're getting this because “${label}” emails are on for your Byline account.`,
    manage: options.settingsHref ? { label: "Change what you get", href: options.settingsHref } : null
  });
  return { subject, text, html };
}

/** "just now", "5 min ago", "3 h ago", then a short date. */
export function relativeTime(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (seconds < 60) return "just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(iso));
}

/* ------------------------------------------------------------ where it opens */

/** A Story notification's tab (and transcript or distribution), as the Story screen's legacy query. */
export function notificationTab(data: unknown): string {
  const record = (data && typeof data === "object" ? data : {}) as { tab?: unknown; transcriptId?: unknown; distribution?: unknown };
  // The Write workspace with one of its side panels open (ui/collab/WritingPanel.tsx).
  if (record.tab === "suggestions" || record.tab === "comments" || record.tab === "drafts") return `?view=write&panel=${record.tab}`;
  if (record.tab !== "reporting" && record.tab !== "publish" && record.tab !== "history" && record.tab !== "live") return "";
  const transcript = Number(record.transcriptId);
  const distribution = Number(record.distribution);
  return `?tab=${record.tab}${Number.isSafeInteger(transcript) && transcript > 0 ? `&transcript=${transcript}` : ""}${Number.isSafeInteger(distribution) && distribution > 0 ? `&distribution=${distribution}` : ""}`;
}

export const NOTIFICATION_LANDING: Partial<Record<NotificationKind, string>> = {
  frontPageFailures: "/front-page",
  distributionAssignments: "/distribution",
  distributionApproval: "/distribution",
  distributionFailures: "/distribution",
  taskAssignments: "/assignments",
  highPriorityTasks: "/assignments"
};

/**
 * Where a notification opens, below the admin route: its Story (and tab) when
 * it has one; otherwise a task opens in Assignments, and other kinds go to
 * their desk. Null when there is nowhere better than Home.
 */
export function notificationPath(kind: NotificationKind, storyId: number | string | null, data: unknown): string | null {
  const blocked = kind === "assignmentBlocked" ? assignmentKey(data) : null;
  if (blocked) return `/assignments?item=${blocked}`;
  if (storyId !== null) return `/collections/stories/${storyId}${notificationTab(data)}`;
  const key = assignmentKey(data);
  if ((kind === "taskAssignments" || kind === "highPriorityTasks") && key) return `/assignments?item=${key}`;
  return NOTIFICATION_LANDING[kind] ?? null;
}


/* -------------------------------------------------------- acting on one */

/** The Assignments row (`task-12`, `production-3`, `appointment-9`) a notification is about, when it names one. */
export function assignmentKey(data: unknown): string | null {
  const record = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  for (const [field, source] of [["taskId", "task"], ["productionId", "production"], ["appointmentId", "appointment"]] as const) {
    const id = Number(record[field]);
    if (Number.isSafeInteger(id) && id > 0) return `${source}-${id}`;
  }
  return null;
}

/**
 * Kinds that ask the person to do something. These stay under "Waiting on you"
 * until the work is done, however often they are read; everything else is an
 * update. A reminder is an update: the assignment it is about is already listed.
 */
export const ACTION_KINDS: ReadonlySet<NotificationKind> = new Set<NotificationKind>([
  "storyAssignments", "readyForReview", "storyReturned", "mediaAssignments", "highPriorityTasks", "taskAssignments", "appointments",
  "publishingFailures", "distributionAssignments", "distributionApproval", "distributionFailures", "frontPageFailures", "reviewRouting",
  "liveDesk", "assignmentBlocked"
]);

export const asksForAction = (facts: Pick<NotificationFacts, "kind" | "reminder">) => !facts.reminder && ACTION_KINDS.has(facts.kind);

/** The one thing to do next, as the button or link says it. */
export const notificationAction = (facts: NotificationFacts) => emailCopy(facts).action;
export const notificationKicker = (facts: NotificationFacts) => emailCopy(facts).kicker;

/**
 * What a notification is about, for folding repeats into one inbox row and one
 * push. Two reminders, or two destinations on one story, are different things.
 */
export function notificationSubject(facts: Pick<NotificationFacts, "kind" | "reminder">, input: { id: number | string; storyId: number | string | null; data?: unknown }): string {
  if (facts.reminder || facts.kind === "dueDigest") return `${facts.kind}:${input.id}`;
  const distribution = Number((input.data as { distribution?: unknown } | null | undefined)?.distribution);
  const record = assignmentKey(input.data) ?? (Number.isSafeInteger(distribution) && distribution > 0 ? `distribution-${distribution}` : null);
  return `${facts.kind}:${record ?? input.storyId ?? input.id}`;
}

/* ------------------------------------------------------------------- push */

/** Local hours (newsroom time) when a non-urgent push waits: from 9 p.m. until 7 a.m. */
export const QUIET_HOURS = { from: 21, to: 7 } as const;

/** Coverage in progress and something starting soon cannot wait for morning. */
export const isUrgent = (facts: Pick<NotificationFacts, "kind" | "reminder">) => facts.kind === "liveDesk" || facts.reminder?.type === "appointment";

export type PushMessage = {
  id: number;
  title: string;
  body: string;
  /** Replaces an earlier push about the same thing instead of stacking another. */
  tag: string;
  /** A path on this newsroom; never an absolute or third-party address. */
  url: string;
  unread: number;
};

/** What the lock screen shows. The same facts as the inbox row, never story text beyond its headline. */
export function pushMessage(facts: NotificationFacts, input: { id: number; storyId: number | string | null; path: string; unread: number; data?: unknown }): PushMessage {
  return {
    id: input.id,
    title: notificationKicker(facts),
    body: describeNotification(facts),
    tag: notificationSubject(facts, input),
    url: input.path,
    unread: input.unread
  };
}

/** Where browsers' push services live. A subscription anywhere else is refused: the server posts to it. */
const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", ".push.apple.com", ".notify.windows.com"];

export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 1000) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.port || url.username || url.password) return false;
    return PUSH_HOSTS.some((host) => (host.startsWith(".") ? url.hostname.endsWith(host) : url.hostname === host));
  } catch {
    return false;
  }
}

/** When a non-urgent push raised `now` should go out: null for now, otherwise the end of tonight's quiet hours. */
export function quietUntil(now: Date, timeZone: string): Date | null {
  const local = instantToLocal(now, timeZone);
  const hour = Number(local.slice(11, 13));
  if (hour >= QUIET_HOURS.to && hour < QUIET_HOURS.from) return null;
  const day = hour >= QUIET_HOURS.from ? addDays(local.slice(0, 10), 1) : local.slice(0, 10);
  return new Date(localToInstant(`${day}T${String(QUIET_HOURS.to).padStart(2, "0")}:00`, timeZone));
}
