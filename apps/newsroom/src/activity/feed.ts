import {
  CATEGORY_LABELS,
  ACTIVITY_CATEGORIES,
  isActivityCategory,
  type ActivityCategory,
  type ActivityEntry,
  type ActivityFilterOptions,
  type ActivityPage,
  type ActivityPerson,
  type ActivitySubject
} from "@byline/newsroom-screens/activity/activity-model";
import { APIError, type CollectionSlug, type Where } from "payload";
import { loadCollectionScope } from "../access/collection-context";
import { inIds, relatedStories } from "../access/story-context";
import { relationId, relationIds } from "../access/user";
import { addDays, localToInstant } from "../domain/dates";
import { COLLECTIONS_PATH, DATA_PATH, MEDIA_PATH, POLLS_PATH } from "../domain/navigation";
import { userAvatarUrls } from "../newsroom/portraits";
import { readableStories, type ScreenContext } from "../newsroom/screen-models";
import type { Collection as ProjectDoc, StoryActivity } from "../payload-types";
import { storedAttribution } from "./attribution";
import { ACTIVITY_CATALOG, actionsIn, isActivityAction, type ActivityAction } from "./catalog";

/**
 * The newsroom activity read model (docs/newsroom-activity.md#read-model).
 *
 * Two sources, merged newest first: the activity log (`story-activity`) and
 * each Story's own saved versions, which are its edit history and are never
 * copied into the log. Both are read as the viewer (`overrideAccess: false`),
 * so Payload's access decides what is in the page; confidential reporting
 * material is then checked against the material itself, and anything about a
 * record the viewer cannot read is dropped.
 *
 * Pages are keyed by a cursor over (time, source, id), so a page never
 * repeats or skips an entry however the reader filters. Every read is bounded
 * by the page size; references are hydrated in one query per kind.
 */

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;
/** Rounds of reading past entries the viewer can't see before returning a short page. */
const ROUNDS = 4;
const LOG = 1;
const VERSION = 0;

type Cursor = { at: string; rank: typeof LOG | typeof VERSION; id: number };

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify([cursor.at, cursor.rank, cursor.id])).toString("base64url");
}

export function decodeCursor(value: string | null | undefined): Cursor | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 3 && typeof parsed[0] === "string" && !Number.isNaN(Date.parse(parsed[0]))
      && (parsed[1] === LOG || parsed[1] === VERSION) && Number.isSafeInteger(parsed[2]) && parsed[2] > 0) {
      return { at: new Date(parsed[0]).toISOString(), rank: parsed[1], id: parsed[2] };
    }
  } catch {
    // fall through
  }
  throw new APIError("That page of activity is no longer available. Reload to start again.", 400);
}

export type FeedQuery = {
  scope: "mine" | "newsroom";
  person: number | null;
  category: ActivityCategory | null;
  story: number | null;
  project: number | null;
  from: string | null;
  to: string | null;
  cursor: Cursor | null;
  limit: number;
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function parseFeedQuery(params: URLSearchParams): FeedQuery {
  const id = (key: string) => {
    const raw = params.get(key);
    if (raw === null || raw === "") return null;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value <= 0) throw new APIError(`That ${key} isn't valid.`, 400);
    return value;
  };
  const day = (key: string) => {
    const raw = params.get(key);
    if (!raw) return null;
    if (!DAY.test(raw) || Number.isNaN(Date.parse(`${raw}T12:00:00Z`))) throw new APIError("Use dates like 2026-12-01.", 400);
    return raw;
  };
  const category = params.get("category") || null;
  if (category !== null && !isActivityCategory(category)) throw new APIError("That kind of activity isn't known.", 400);
  const from = day("from");
  const to = day("to");
  if (from && to && to < from) throw new APIError("The end date can't be before the start date.", 400);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.trunc(Number(params.get("limit"))) || DEFAULT_LIMIT));
  return { scope: params.get("scope") === "mine" ? "mine" : "newsroom", person: id("person"), category, story: id("story"), project: id("project"), from, to, cursor: decodeCursor(params.get("cursor")), limit };
}

/* ----------------------------------------------------------------- sources */

type LogRow = Pick<StoryActivity, "id" | "story" | "project" | "action" | "actor" | "recordId" | "recordKey" | "subject" | "onBehalfOf" | "origin" | "application" | "createdAt" | "historicalSource" | "historicalEvidence">;
type VersionRow = { id: number; parent: unknown; updatedAt: string; version: { versionActor?: number | null; versionOrigin?: string | null; versionApplication?: unknown; createdAt?: string | null; updatedAt?: string | null } };
type Raw = { rank: typeof LOG; at: string; id: number; log: LogRow } | { rank: typeof VERSION; at: string; id: number; version: VersionRow };

const keyOf = (raw: Raw) => `${raw.rank === LOG ? "a" : "v"}:${raw.id}`;
const cursorOf = (raw: Raw): Cursor => ({ at: raw.at, rank: raw.rank, id: raw.id });
const newestFirst = (a: Raw, b: Raw) => b.at.localeCompare(a.at) || b.rank - a.rank || b.id - a.id;

/** Rows strictly after `cursor` in (time desc, source desc, id desc) order. */
function after(field: string, rank: number, cursor: Cursor | null): Where[] {
  if (!cursor) return [];
  if (rank < cursor.rank) return [{ [field]: { less_than_equal: cursor.at } }];
  if (rank > cursor.rank) return [{ [field]: { less_than: cursor.at } }];
  return [{ or: [{ [field]: { less_than: cursor.at } }, { and: [{ [field]: { equals: cursor.at } }, { id: { less_than: cursor.id } }] }] }];
}

/** `field` is unset or false. Payload compares in SQL, where NULL is neither equal nor unequal. */
const unsetOr = (field: string, condition: Record<string, unknown>): Where => ({ or: [{ [field]: { exists: false } }, { [field]: condition }] });

type Narrowing = { log: Where[]; version: Where[] | null };

/** The account's own work, for "Mine": stories they're on and Projects they lead or belong to, whatever their role. */
async function myWork(ctx: ScreenContext) {
  const [stories, projects] = await Promise.all([relatedStories(ctx.req, ctx.user), loadCollectionScope(ctx.req, ctx.user)]);
  return { stories: [...stories.managed, ...stories.participant], projects: projects.all ? [] : [...projects.led, ...projects.member] };
}

async function projectStories(ctx: ScreenContext, project: number) {
  const doc = await ctx.req.payload.findByID({ collection: "collections", id: project, depth: 0, select: { stories: true }, disableErrors: true, req: ctx.req, overrideAccess: false });
  return doc ? relationIds(doc.stories) : [];
}

async function narrowing(ctx: ScreenContext, query: FeedQuery): Promise<Narrowing> {
  const log: Where[] = [];
  let version: Where[] | null = [
    { "version._status": { equals: "draft" } },
    unsetOr("version.versionRestored", { equals: false }),
    // Byline's own background saves are not anyone's edits.
    unsetOr("version.versionOrigin", { not_equals: "system" })
  ];
  if (query.from) {
    const start = localToInstant(`${query.from}T00:00`, ctx.timeZone);
    log.push({ createdAt: { greater_than_equal: start } });
    version.push({ updatedAt: { greater_than_equal: start } });
  }
  if (query.to) {
    const end = localToInstant(`${addDays(query.to, 1)}T00:00`, ctx.timeZone);
    log.push({ createdAt: { less_than: end } });
    version.push({ updatedAt: { less_than: end } });
  }
  if (query.person) {
    log.push({ actor: { equals: query.person } });
    version.push({ "version.versionActor": { equals: query.person } });
  }
  if (query.category) {
    log.push({ action: { in: actionsIn(query.category).filter((action) => action !== "story-edited") } });
    if (query.category !== "stories") version = null;
  }
  if (query.story) {
    log.push({ story: { equals: query.story } });
    version?.push({ parent: { equals: query.story } });
  }
  if (query.project) {
    const stories = await projectStories(ctx, query.project);
    log.push({ or: [{ project: { equals: query.project } }, inIds("story", stories)] });
    version?.push(inIds("parent", stories));
  }
  if (query.scope === "mine") {
    const mine = await myWork(ctx);
    log.push({ or: [{ actor: { equals: ctx.user.id } }, inIds("story", mine.stories), inIds("project", mine.projects)] });
    version?.push({ or: [{ "version.versionActor": { equals: ctx.user.id } }, inIds("parent", mine.stories)] });
  }
  return { log, version };
}

async function readLog(ctx: ScreenContext, where: Where[], cursor: Cursor | null, limit: number): Promise<Raw[]> {
  const { docs } = await ctx.req.payload.find({
    collection: "story-activity", where: { and: [...where, ...after("createdAt", LOG, cursor)] }, sort: ["-createdAt", "-id"],
    limit, pagination: false, depth: 0, req: ctx.req, overrideAccess: false
  });
  return (docs as LogRow[]).map((log) => ({ rank: LOG, at: new Date(log.createdAt).toISOString(), id: log.id, log }));
}

async function readVersions(ctx: ScreenContext, where: Where[], cursor: Cursor | null, limit: number): Promise<Raw[]> {
  const { docs } = await ctx.req.payload.findVersions({
    collection: "stories", where: { and: [...where, ...after("updatedAt", VERSION, cursor)] }, sort: ["-updatedAt", "-id"],
    limit, pagination: false, depth: 0, req: ctx.req, overrideAccess: false,
    select: { parent: true, updatedAt: true, version: { versionActor: true, versionOrigin: true, versionApplication: true, createdAt: true, updatedAt: true } }
  });
  return (docs as unknown as VersionRow[]).map((version) => ({ rank: VERSION, at: new Date(version.updatedAt).toISOString(), id: Number(version.id), version }));
}

/* --------------------------------------------------------------- hydration */

/**
 * A creation's version is written before the afterChange hook logs story-created.
 * Payload may assign slightly different timestamps to the nested document on
 * creation, so exact equality of its createdAt and updatedAt is only a fallback
 * for older stories without a readable creation row.
 */
export const isCreationVersion = (row: Pick<VersionRow, "version"> & Partial<Pick<VersionRow, "updatedAt">>, creationAt?: string) =>
  creationAt && row.updatedAt
    ? Date.parse(row.updatedAt) <= Date.parse(creationAt)
    : Boolean(row.version.createdAt) && row.version.createdAt === row.version.updatedAt;


const num = (value: unknown) => {
  const id = Number(relationId(value));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};
const unique = (values: Array<number | null>) => [...new Set(values.filter((value): value is number => value !== null))];

/** Look up creation independently of feed filters and pagination. */
async function storyCreationTimes(ctx: ScreenContext, ids: number[]): Promise<Map<number, string>> {
  const times = new Map<number, string>();
  if (!ids.length) return times;
  const { docs } = await ctx.req.payload.find({
    collection: "story-activity",
    where: { and: [inIds("story", ids), { action: { equals: "story-created" } }, { historicalKey: { exists: false } }] },
    select: { story: true, createdAt: true }, sort: "createdAt",
    depth: 0, pagination: false, req: ctx.req, overrideAccess: false
  });
  for (const row of docs) {
    const id = num(row.story);
    if (id !== null && !times.has(id)) times.set(id, row.createdAt);
  }
  return times;
}

/** Accounts as activity names them. Disabled accounts keep their name; nothing about an account is invented. */
export async function staffPeople(ctx: ScreenContext, ids: number[]): Promise<Map<number, ActivityPerson>> {
  if (!ids.length) return new Map();
  const { docs } = await ctx.req.payload.find({
    collection: "users", where: { id: { in: ids } }, select: { name: true, enabled: true, linkedPerson: true },
    depth: 0, pagination: false, req: ctx.req, overrideAccess: false
  });
  const avatars = await userAvatarUrls(ctx, docs);
  return new Map(docs.map((user) => [user.id, {
    id: user.id, name: user.name, avatarUrl: avatars.get(user.id) ?? null, href: staffHref(ctx, user.id), active: user.enabled !== false
  }]));
}

export const staffHref = (ctx: Pick<ScreenContext, "admin">, id: number) => `${ctx.admin}/staff/${id}`;
export const storyHref = (ctx: Pick<ScreenContext, "admin">, id: number) => `${ctx.admin}/collections/stories/${id}`;
const projectHref = (ctx: ScreenContext, id: number, tab?: string) => `${ctx.admin}${COLLECTIONS_PATH}?collection=${id}${tab ? `&tab=${tab}` : ""}`;

async function titles(ctx: ScreenContext, collection: CollectionSlug, ids: number[], field: string, override = false): Promise<Map<number, Record<string, unknown>>> {
  if (!ids.length) return new Map();
  const { docs } = await ctx.req.payload.find({
    collection, where: { id: { in: ids } }, select: field ? { [field]: true } : {}, depth: 0, pagination: false, req: ctx.req, overrideAccess: override
  } as never) as unknown as { docs: Array<Record<string, unknown> & { id: number }> };
  return new Map(docs.map((doc) => [doc.id, doc]));
}

type ReportingKind = "reporting-files" | "reporting-notes" | "reporting-transcripts" | "transcript-selections";

/**
 * Which reporting rows the viewer may see: only those whose material they can
 * read now (confidential material is its creator's, the assigned editor's and
 * administrators'). Material that is gone can't be checked, so it isn't shown.
 */
async function reportingVisibility(ctx: ScreenContext, logs: LogRow[]) {
  const wanted = new Map<ReportingKind, Set<number>>();
  const legacy = new Set<number>();
  const add = (kind: ReportingKind, id: number) => { if (!wanted.has(kind)) wanted.set(kind, new Set()); wanted.get(kind)!.add(id); };
  for (const row of logs) {
    const kind = isActivityAction(row.action) ? ACTIVITY_CATALOG[row.action].reporting : undefined;
    const id = num(row.recordId);
    if (!kind || id === null) continue;
    if (kind !== "material") add(kind, id);
    else if (row.subject === "reporting-file") add("reporting-files", id);
    else if (row.subject === "reporting-note") add("reporting-notes", id);
    else { add("reporting-files", id); add("reporting-notes", id); legacy.add(id); }
  }
  const readable = new Map<ReportingKind, Set<number>>();
  const existing = new Map<ReportingKind, Set<number>>();
  await Promise.all([...wanted].map(async ([kind, ids]) => {
    const list = [...ids];
    readable.set(kind, new Set((await titles(ctx, kind, list, "")).keys()));
    // Before attribution, a confidentiality change didn't say whether it was a note or a file: check both.
    const old = list.filter((id) => legacy.has(id));
    if (old.length) existing.set(kind, new Set((await titles(ctx, kind, old, "", true)).keys()));
  }));
  const can = (kind: ReportingKind, id: number) => readable.get(kind)?.has(id) === true;
  return (row: LogRow) => {
    const kind = isActivityAction(row.action) ? ACTIVITY_CATALOG[row.action].reporting : undefined;
    if (!kind) return true;
    const id = num(row.recordId);
    if (id === null) return false;
    if (kind !== "material") return can(kind, id);
    if (row.subject === "reporting-file") return can("reporting-files", id);
    if (row.subject === "reporting-note") return can("reporting-notes", id);
    const kinds = (["reporting-files", "reporting-notes"] as const).filter((candidate) => existing.get(candidate)?.has(id));
    return kinds.length > 0 && kinds.every((candidate) => can(candidate, id));
  };
}

const clip = (text: string, length = 140) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

async function hydrate(ctx: ScreenContext, raws: Raw[]): Promise<Map<string, ActivityEntry>> {
  const logs = raws.flatMap((raw) => (raw.rank === LOG ? [raw.log] : []));
  const versions = raws.flatMap((raw) => (raw.rank === VERSION ? [raw.version] : []));
  const ofSubject = (subject: string) => unique(logs.filter((row) => row.subject === subject && !num(row.story)).map((row) => num(row.recordId)));
  const storyIds = unique([...logs.map((row) => num(row.story)), ...versions.map((row) => num(row.parent))]);
  const userIds = unique([...logs.flatMap((row) => [num(row.actor), num(row.onBehalfOf)]), ...versions.map((row) => num(row.version.versionActor))]);
  const projectIds = unique(logs.filter((row) => !num(row.story)).map((row) => num(row.project)));

  const [stories, people, projects, media, polls, data, tasks, reporting, creationTimes] = await Promise.all([
    readableStories(ctx, storyIds, { headline: true }).then((rows) => new Map(rows.map((story) => [story.id, story.headline?.trim() || "Untitled story"]))),
    staffPeople(ctx, userIds),
    projectIds.length ? ctx.req.payload.find({ collection: "collections", where: { id: { in: projectIds } }, select: { name: true, milestones: true, decisions: true }, depth: 0, pagination: false, req: ctx.req, overrideAccess: false })
      .then(({ docs }) => new Map((docs as ProjectDoc[]).map((doc) => [doc.id, doc]))) : new Map<number, ProjectDoc>(),
    titles(ctx, "media", ofSubject("media"), "mimeType"),
    titles(ctx, "poll-surveys", ofSubject("poll"), "title"),
    titles(ctx, "data-projects", ofSubject("data-project"), "title"),
    titles(ctx, "tasks", ofSubject("task"), "title"),
    reportingVisibility(ctx, logs),
    storyCreationTimes(ctx, unique(versions.map((row) => num(row.parent))))
  ]);

  const person = (id: unknown) => {
    const key = num(id);
    return key === null ? null : people.get(key) ?? null;
  };
  const storySubject = (id: number): ActivitySubject => ({ kind: "story", id, label: stories.get(id)!, href: storyHref(ctx, id) });

  const entries = new Map<string, ActivityEntry>();
  for (const raw of raws) {
    if (raw.rank === VERSION) {
      const story = num(raw.version.parent);
      if (story === null || !stories.has(story)) continue;
      // The version saved with a new Story is its creation, which the log already says.
      if (isCreationVersion(raw.version, creationTimes.get(story))) continue;
      const action: ActivityAction = "story-edited";
      entries.set(keyOf(raw), {
        id: keyOf(raw), action, category: ACTIVITY_CATALOG[action].category, text: ACTIVITY_CATALOG[action].text, plural: ACTIVITY_CATALOG[action].plural ?? null,
        occurredAt: raw.at, actor: person(raw.version.version.versionActor), attribution: storedAttribution(raw.version.version.versionOrigin, raw.version.version.versionApplication),
        subject: storySubject(story)
      });
      continue;
    }
    const row = raw.log;
    if (!isActivityAction(row.action) || !reporting(row)) continue;
    const def = ACTIVITY_CATALOG[row.action];
    const storyId = num(row.story);
    const projectId = num(row.project);
    const recordId = num(row.recordId);
    let subject: ActivitySubject | null = null;
    let detail: string | null = null;
    if (storyId !== null) {
      if (!stories.has(storyId)) continue;
      subject = storySubject(storyId);
    } else if (projectId !== null) {
      const project = projects.get(projectId);
      if (!project) continue;
      subject = { kind: "project", id: projectId, label: project.name, href: projectHref(ctx, projectId, row.subject === "task" ? "tasks" : undefined) };
      if (row.subject === "milestone") detail = (project.milestones ?? []).find((item) => String(item.id) === row.recordKey)?.label ?? null;
      if (row.subject === "decision") detail = clip((project.decisions ?? []).find((item) => String(item.id) === row.recordKey)?.text ?? "") || null;
      if (row.subject === "task" && recordId !== null) detail = (tasks.get(recordId)?.title as string | undefined) ?? null;
    } else if (row.subject === "media" && recordId !== null) {
      const asset = media.get(recordId);
      const image = String(asset?.mimeType ?? "").startsWith("image/");
      subject = { kind: "media", id: recordId, label: image ? "a photo" : "a file", href: asset ? `${ctx.admin}${MEDIA_PATH}?asset=${recordId}` : null, image };
    } else if (row.subject === "poll" && recordId !== null) {
      const poll = polls.get(recordId);
      if (!poll) continue;
      subject = { kind: "poll", id: recordId, label: String(poll.title ?? "Untitled poll"), href: `${ctx.admin}${POLLS_PATH}?poll=${recordId}` };
    } else if (row.subject === "data-project" && recordId !== null) {
      const project = data.get(recordId);
      subject = { kind: "data-project", id: recordId, label: project ? String(project.title ?? "Untitled project") : "a data project", href: project ? `${ctx.admin}${DATA_PATH}?project=${recordId}` : null };
    } else continue;
    const attribution = storedAttribution(row.origin, row.application);
    entries.set(keyOf(raw), {
      id: keyOf(raw), action: row.action, category: def.category, text: def.text, plural: def.plural ?? null, occurredAt: raw.at,
      actor: person(row.actor), attribution: { ...attribution, onBehalfOf: attribution.origin === "system" ? person(row.onBehalfOf) : null },
      subject, detail,
      ...(row.historicalSource && row.historicalEvidence ? { historical: { source: row.historicalSource, evidence: row.historicalEvidence } } : {})
    });
  }
  return entries;
}

/* -------------------------------------------------------------------- feed */

export async function activityFeed(ctx: ScreenContext, query: FeedQuery): Promise<ActivityPage> {
  const { log, version } = await narrowing(ctx, query);
  const visible: ActivityEntry[] = [];
  const positions: Cursor[] = [];
  let cursor = query.cursor;
  let exhausted = false;
  for (let round = 0; round < ROUNDS && visible.length <= query.limit && !exhausted; round += 1) {
    const want = query.limit + 1 - visible.length;
    const [logs, versions] = await Promise.all([readLog(ctx, log, cursor, want), version ? readVersions(ctx, version, cursor, want) : Promise.resolve([])]);
    const all = [...logs, ...versions].sort(newestFirst);
    const batch = all.slice(0, want);
    exhausted = logs.length < want && versions.length < want && all.length <= want;
    if (!batch.length) { exhausted = true; break; }
    const entries = await hydrate(ctx, batch);
    for (const raw of batch) {
      const entry = entries.get(keyOf(raw));
      if (entry) { visible.push(entry); positions.push(cursorOf(raw)); }
    }
    cursor = cursorOf(batch[batch.length - 1]!);
  }
  const items = visible.slice(0, query.limit);
  const nextCursor = visible.length > query.limit ? encodeCursor(positions[query.limit - 1]!) : exhausted || !cursor ? null : encodeCursor(cursor);
  return { items, nextCursor, timezone: ctx.timeZone, generatedAt: ctx.now.toISOString() };
}

/** A Story's activity, for the Story workspace. */
export async function storyActivity(ctx: ScreenContext, story: number, limit = 30): Promise<ActivityEntry[]> {
  return (await activityFeed(ctx, { ...BLANK, story, limit })).items;
}

/** A Project's own activity and its stories', for the Project workspace. */
export async function projectActivity(ctx: ScreenContext, project: number, limit = 50): Promise<ActivityEntry[]> {
  return (await activityFeed(ctx, { ...BLANK, project, limit })).items;
}

const BLANK: FeedQuery = { scope: "newsroom", person: null, category: null, story: null, project: null, from: null, to: null, cursor: null, limit: DEFAULT_LIMIT };

/** What the Activity workspace can filter by. Every option is something this account may already read. */
export async function activityFilters(ctx: ScreenContext): Promise<ActivityFilterOptions> {
  const [users, projects] = await Promise.all([
    ctx.req.payload.find({ collection: "users", where: { enabled: { equals: true } }, select: { name: true }, sort: "name", depth: 0, pagination: false, req: ctx.req, overrideAccess: false }),
    ctx.req.payload.find({ collection: "collections", select: { name: true }, sort: "name", depth: 0, pagination: false, req: ctx.req, overrideAccess: false })
  ]);
  const people = await staffPeople(ctx, users.docs.map((user) => user.id));
  return {
    people: users.docs.flatMap((user) => people.get(user.id) ?? []),
    projects: projects.docs.map((project) => ({ id: project.id, name: project.name })),
    categories: ACTIVITY_CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] }))
  };
}
