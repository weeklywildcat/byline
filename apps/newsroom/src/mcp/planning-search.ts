import type { CollectionSlug, DataFromCollectionSlug, TypedCollectionSelect, Where } from "payload";
import { inIds, storyScope } from "../access/story-context";
import type { ScreenContext } from "../newsroom/screen-models";

export const SEARCH_KINDS = ["story", "collection", "task", "appointment", "production", "meeting", "event", "plan"] as const;
export type SearchKind = typeof SEARCH_KINDS[number];
export const SEARCH_LIMIT = 25;
export const CANDIDATE_LIMIT = 100;
const stopWords = new Set(["a", "an", "the", "and", "or", "of", "for", "to", "in", "on", "at", "with", "find", "show", "me"]);
const normalize = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") ?? "";

export function searchTerms(query: string) {
  const phrase = normalize(query);
  const words = [...new Set(phrase.split(" ").filter(Boolean))];
  const useful = words.filter(word => !stopWords.has(word));
  return { phrase, terms: (useful.length ? useful : words).slice(0, 12) };
}
type Terms = ReturnType<typeof searchTerms>;

/** Every meaningful term must match an explicitly allowed field. No SQL
 * wildcards from user input, note/body matches or cross-tenant index. */
export function termWhere(terms: Terms, fields: readonly string[]): Where {
  return { and: terms.terms.map(term => ({ or: fields.map(field => ({ [field]: { like: term } })) })) };
}

export type Candidate = {
  kind: SearchKind; recordId: number; title: string; updatedAt: string;
  aliases?: string[]; status?: string | null; date?: string | null;
};
export function relevance(terms: Terms, candidate: Candidate) {
  const title = normalize(candidate.title);
  const aliases = (candidate.aliases ?? []).map(normalize);
  const words = new Set(title.split(" "));
  const fields = [title, ...aliases];
  if (!terms.terms.length || !terms.terms.every(term => fields.some(field => field.includes(term)))) return 0;
  const meaningfulTitle = title.split(" ").filter(word => !stopWords.has(word)).join(" ");
  const meaningfulQuery = terms.terms.join(" ");
  if (title === terms.phrase) return 1000;
  if (meaningfulTitle === meaningfulQuery) return 900;
  if ((" " + title + " ").includes(" " + terms.phrase + " ")) return 800;
  if ((" " + meaningfulTitle + " ").includes(" " + meaningfulQuery + " ")) return 750;
  if (terms.terms.every(term => words.has(term))) return 600;
  if (terms.terms.every(term => title.includes(term))) return 400;
  return 100 + terms.terms.filter(term => title.includes(term)).length;
}
export function rankCandidates(terms: Terms, candidates: Candidate[]) {
  return candidates.map(candidate => ({ candidate, score: relevance(terms, candidate) }))
    .filter(row => row.score > 0)
    .sort((a, b) => b.score - a.score || b.candidate.updatedAt.localeCompare(a.candidate.updatedAt)
      || SEARCH_KINDS.indexOf(a.candidate.kind) - SEARCH_KINDS.indexOf(b.candidate.kind) || a.candidate.recordId - b.candidate.recordId)
    .map(row => row.candidate);
}

type Filters = { kinds?: SearchKind[]; updatedAfter?: string; updatedBefore?: string };
const read = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 as const });
const andWhere = (...conditions: Where[]): Where => ({ and: conditions });
function dateConditions(filters: Filters): Where[] {
  return [
    ...(filters.updatedAfter ? [{ updatedAt: { greater_than_equal: filters.updatedAfter } }] : []),
    ...(filters.updatedBefore ? [{ updatedAt: { less_than_equal: filters.updatedBefore } }] : [])
  ];
}
const title = (value: string | null | undefined, fallback: string) => value?.trim() || fallback;
type Batch = { candidates: Candidate[]; incomplete: boolean };
const empty = (): Batch => ({ candidates: [], incomplete: false });
function merge(batches: Batch[]): Batch {
  return { candidates: batches.flatMap(batch => batch.candidates), incomplete: batches.some(batch => batch.incomplete) };
}

/** Search bounded, access-controlled candidates before relevance sorting.
 * Each kind has its own budget so recent stories cannot crowd out meetings. */
async function byKind<C extends CollectionSlug>(
  ctx: ScreenContext, collection: C, terms: Terms, filters: Filters,
  fields: string[], select: TypedCollectionSelect[C],
  project: (row: DataFromCollectionSlug<C>) => Candidate, extra: Where[] = [], draft?: boolean
): Promise<Batch> {
  const result = await ctx.req.payload.find<C, TypedCollectionSelect[C], boolean>({
    collection, where: andWhere(termWhere(terms, fields), ...dateConditions(filters), ...extra),
    select, sort: ["-updatedAt", "id"], limit: CANDIDATE_LIMIT, ...read(ctx), ...(draft === undefined ? {} : { draft })
  });
  return { candidates: result.docs.map(row => project(row as DataFromCollectionSlug<C>)), incomplete: result.hasNextPage };
}

/** A manager searches the current draft; a participant searches the published
 * copy (or the current draft if it has never been published). The standard
 * citation tools only include stories whose planning workspace they can open.
 * The legacy stories_search can additionally discover other published titles. */
async function storyCandidates(ctx: ScreenContext, terms: Terms, filters: Filters, includePublic: boolean): Promise<Batch> {
  const scope = await storyScope(ctx.req);
  if (!scope) return empty();
  const fields = ["headline", "deck", "slug"];
  const select = { headline: true, deck: true, slug: true, updatedAt: true } as const;
  const project = (row: { id: number; headline?: string; deck?: string | null; slug?: string; updatedAt: string }): Candidate =>
    ({ kind: "story", recordId: row.id, title: title(row.headline, "Untitled story"), aliases: [row.deck ?? "", row.slug ?? ""], updatedAt: row.updatedAt });
  const search = (extra: Where[], draft: boolean) => byKind(ctx, "stories", terms, filters, fields, select, project, extra, draft);
  if (scope.all) return search([], true);
  // Determine publication from live rows, not from the latest version's _status.
  const publicParticipants = scope.participant.length ? await ctx.req.payload.find({
    collection: "stories", where: andWhere(inIds("id", scope.participant), { _status: { equals: "published" } }),
    select: { _status: true }, pagination: false, draft: false, ...read(ctx)
  }) : { docs: [] };
  const published = new Set(publicParticipants.docs.map(row => String(row.id)));
  const draftIds = [...scope.managed, ...scope.participant.filter(id => !published.has(String(id)))];
  return merge(await Promise.all([
    draftIds.length ? search([inIds("id", draftIds)], true) : empty(),
    includePublic ? search([{ _status: { equals: "published" } }, ...(draftIds.length ? [{ id: { not_in: draftIds } }] : [])], false)
      : published.size ? search([inIds("id", [...published]), { _status: { equals: "published" } }], false) : empty()
  ]));
}

export async function planningSearch(ctx: ScreenContext, query: string, filters: Filters = {}, includePublicStories = false) {
  const terms = searchTerms(query);
  if (!terms.terms.length) return empty();
  const kinds = [...new Set(filters.kinds ?? SEARCH_KINDS)];
  const candidates = await Promise.all(kinds.map(kind => {
    switch (kind) {
      case "story": return storyCandidates(ctx, terms, filters, includePublicStories);
      case "collection": return byKind(ctx, "collections", terms, filters, ["name"], { name: true, status: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.name, status: row.status, updatedAt: row.updatedAt }));
      case "task": return byKind(ctx, "tasks", terms, filters, ["title"], { title: true, state: true, due: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.title, status: row.state, date: row.due, updatedAt: row.updatedAt }));
      case "appointment": return byKind(ctx, "appointments", terms, filters, ["title"], { title: true, status: true, startAt: true, windowStart: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.title, status: row.status, date: row.startAt ?? row.windowStart, updatedAt: row.updatedAt }));
      case "production": return byKind(ctx, "production-assignments", terms, filters, ["title"], { title: true, status: true, deadline: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.title, status: row.status, date: row.deadline, updatedAt: row.updatedAt }));
      case "meeting": return byKind(ctx, "meetings", terms, filters, ["title", "series"], { title: true, series: true, status: true, startAt: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.title, aliases: [row.series ?? ""], status: row.status, date: row.startAt, updatedAt: row.updatedAt }));
      // Linked plans use the public event's authoritative title and one
      // canonical event reference. Never search unpublished calendar drafts.
      case "event": return byKind(ctx, "events", terms, filters, ["title"], { title: true, eventStatus: true, startAt: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: row.title, status: row.eventStatus, date: row.startAt, updatedAt: row.updatedAt }), [{ _status: { equals: "published" } }], false);
      case "plan": return byKind(ctx, "event-plans", terms, filters, ["title"], { title: true, decision: true, startAt: true, updatedAt: true },
        row => ({ kind, recordId: row.id, title: title(row.title, "Untitled event"), status: row.decision, date: row.startAt, updatedAt: row.updatedAt }), [{ event: { exists: false } }]);
    }
  }));
  const result = merge(candidates);
  return { ...result, candidates: rankCandidates(terms, result.candidates) };
}

export function referenceUrl(ctx: ScreenContext, origin: string, kind: SearchKind, id: number) {
  const paths: Record<SearchKind, string> = {
    story: `/collections/stories/${id}`, collection: `/collections?collection=${id}`,
    task: `/assignments?item=task-${id}`, appointment: `/assignments?item=appointment-${id}`, production: `/assignments?item=production-${id}`,
    meeting: `/calendar?meeting=${id}`, event: `/calendar?plan=event-${id}`, plan: `/calendar?plan=plan-${id}`
  };
  return new URL(ctx.admin + paths[kind], origin).href;
}
export function referenceFor(ctx: ScreenContext, origin: string, kind: SearchKind, id: number, title: string) {
  return { id: `${kind}:${id}`, title, url: referenceUrl(ctx, origin, kind, id) };
}
