import { stableDigest } from "@byline/content";
import { checkpointStory } from "../collab/document";
import { APIError, commitTransaction, initTransaction, killTransaction, restoreVersionOperation, type TypeWithVersion } from "payload";
import { atLeast, sameId } from "../access/user";
import type { Story } from "../payload-types";
import { scheduledPublicationsForStories } from "./scheduled-publication";
import type { ScreenContext } from "./screen-models";
import { storedAttribution } from "../activity/attribution";
import { staffPeople } from "../activity/feed";
import { storyCheckpointNames } from "../writing/checkpoints";
import { STORY_LIVE_PREVIEW_DEPTH } from "../preview/config";

type Version = TypeWithVersion<Story> & { autosave?: boolean };
const options = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 });
const parent = (story: number) => ({ parent: { equals: story } });
const facts = { headline: true, deck: true, slug: true, _status: true, versionActor: true, versionRestored: true, versionOrigin: true, versionApplication: true, versionContributors: true, updatedAt: true } as const;

export async function storyVersions(ctx: ScreenContext, story: number) {
  const payload = ctx.req.payload;
  const found = await payload.findVersions({ collection: "stories", where: parent(story), sort: ["-updatedAt", "-id"], limit: 400, select: { version: facts, autosave: true, updatedAt: true, parent: true }, ...options(ctx) });
  const rows = found.docs as Version[];
  const live = await payload.findByID({ collection: "stories", id: story, draft: false, select: { _status: true }, ...options(ctx) });
  const current = live._status === "published" ? rows.find((row) => row.version._status === "published")?.id ?? null : null;
  const wrote = (row: Version) => (Array.isArray(row.version.versionContributors) ? row.version.versionContributors.filter((id): id is number => typeof id === "number") : []);
  const [names, runs] = [await storyCheckpointNames(ctx.req, story), await payload.find({ collection: "review-runs", where: { story: { equals: story } }, limit: 50, depth: 0, req: ctx.req, overrideAccess: true, select: { submittedVersion: true } })];
  const people = await staffPeople(ctx, [...new Set(rows.flatMap((row) => [row.version.versionActor, ...wrote(row)]).filter((id): id is number => Boolean(id)))]);
  const sent = new Set(runs.docs.map((run) => String(run.submittedVersion)));
  return {
    current, latest: rows[0]?.id ?? null,
    versions: rows.map((row) => ({
      id: row.id, at: row.updatedAt, title: row.version.headline, actor: people.get(row.version.versionActor ?? 0)?.name ?? null,
      // Who saved it and through what (docs/newsroom-activity.md#attribution). Byline's own saves (a scheduled publication) are "system".
      attribution: { actor: people.get(row.version.versionActor ?? 0) ?? null, ...storedAttribution(row.version.versionOrigin, row.version.versionApplication) },
      // Everyone whose writing it holds, when it was written together (docs/collaborative-writing.md#versions).
      contributors: wrote(row).map((id) => people.get(id)).filter((person) => person !== undefined),
      name: names.find((entry) => String(entry.versionId) === String(row.id))?.name ?? null,
      submitted: sent.has(String(row.id)),
      kind: row.version.versionRestored ? "Restored" : row.version._status === "published" ? "Publication" : row.autosave ? "Autosave" : "Draft save"
    }))
  };
}

async function versionFor(ctx: ScreenContext, story: number, version: number) {
  const row = await ctx.req.payload.findVersionByID({ collection: "stories", id: String(version), ...options(ctx) });
  if (!sameId(row.parent, story)) throw new APIError("This version does not belong to this story.", 404);
  return row;
}

/** A saved article for the private preview renderer, never the working draft.
 * The version belongs to the requested Story and Payload enforces readVersions
 * with the caller's own access. Only article fields go to the preview client.
 * Relationships are populated as they exist now; versions don't archive files.
 */
export async function previewStoryVersion(ctx: ScreenContext, story: number, version: number) {
  const row = await ctx.req.payload.findVersionByID({
    collection: "stories", id: String(version), ...options(ctx), depth: STORY_LIVE_PREVIEW_DEPTH,
    select: { parent: true, updatedAt: true, version: {
      headline: true, deck: true, kicker: true, slug: true, publishedAt: true, updatedAt: true,
      section: true, topics: true, contributors: true, featuredMedia: true, featuredCaption: true,
      contentFormat: true, body: true, legacyHtml: true, format: true, video: true, presentation: true,
      immersiveAlignment: true, featureWidth: true, splitImageSide: true, siteNavigation: true, reportingNote: true
    } }
  });
  if (!sameId(row.parent, story)) throw new APIError("This version does not belong to this story.", 404);
  return { at: row.updatedAt, doc: { ...row.version, id: story } };
}

const compare = {
  headline: "Headline", deck: "Deck", kicker: "Kicker", slug: "Slug", publishedAt: "First publication date",
  section: "Section", topics: "Topics", contributors: "Byline", featuredMedia: "Lead image", featuredCaption: "Lead caption",
  format: "Format", video: "Video", presentation: "Presentation", immersiveAlignment: "Headline position", featureWidth: "Image width", splitImageSide: "Image side", siteNavigation: "Site navigation", nothingburger: "Nothingburger",
  reportingNote: "Reporting note", body: "Story body"
} satisfies Partial<Record<keyof Story, string>>;

export async function storyVersion(ctx: ScreenContext, story: number, version: number) {
  const payload = ctx.req.payload;
  const row = await versionFor(ctx, story, version);
  const { docs } = await payload.findVersions({
    collection: "stories", where: { and: [parent(story), { or: [
      { updatedAt: { less_than: row.updatedAt } },
      { and: [{ updatedAt: { equals: row.updatedAt } }, { id: { less_than: row.id } }] }
    ] }] }, sort: ["-updatedAt", "-id"], limit: 1, ...options(ctx)
  });
  const previous = docs[0]?.version;
  const changes = previous ? (Object.entries(compare) as Array<[keyof typeof compare, string]>).flatMap(([field, label]) => {
    const before = previous[field] ?? null;
    const after = row.version[field] ?? null;
    if (stableDigest(before) === stableDigest(after)) return [];
    const text = field === "headline" || field === "deck" || field === "slug";
    return [{ label, before: text ? String(before ?? "") : null, after: text ? String(after ?? "") : null }];
  }) : null;
  return { title: row.version.headline, deck: row.version.deck ?? "", slug: row.version.slug, changes };
}

export async function restoreStoryVersion(ctx: ScreenContext, story: number, input: { version?: unknown; expected?: unknown; discard?: unknown }) {
  if (!Number.isSafeInteger(Number(input.version)) || !Number(input.version)) throw new APIError("Choose a version to restore.", 400);
  const { req } = ctx;
  const payload = req.payload;
  const started = await initTransaction(req);
  try {
    // A shared draft is saved first, so "the latest version" includes everything written together (and the restore retires it).
    await checkpointStory(req, story);
    const version = await versionFor(ctx, story, Number(input.version));
    const history = await storyVersions(ctx, story);
    if (String(history.latest) !== String(input.expected)) throw new APIError("The story changed. Review the latest version and try again.", 409);
    const discard = input.discard === true;
    if (discard && (!atLeast(ctx.user, "editor") || String(history.current) !== String(version.id))) throw new APIError("Only the current published version can replace unpublished changes.", 403);
    const locked = await payload.findByID({ collection: "stories", id: story, includeLockStatus: true, ...options(ctx) }) as Story & { _isLocked?: boolean; _userEditing?: unknown };
    if (locked._isLocked && !sameId(locked._userEditing, ctx.user.id)) throw new APIError("Someone else is editing this story.", 409);
    if ((await scheduledPublicationsForStories(ctx, [story])).has(story)) throw new APIError("Cancel scheduled publication before restoring a version.", 409);
    // The native operation honors draft restore; Payload 3.92's Local API wrapper drops that flag.
    const doc = await restoreVersionOperation<Story>({ collection: payload.collections.stories, id: version.id, draft: !discard, ...options(ctx) });
    if (started) await commitTransaction(req);
    return { doc, published: history.current != null };
  } catch (error) {
    if (started) await killTransaction(req);
    throw error;
  }
}

export type StoryVersions = Awaited<ReturnType<typeof storyVersions>>;
export type StoryVersion = Awaited<ReturnType<typeof storyVersion>>;
