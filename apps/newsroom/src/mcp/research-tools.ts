import type { McpServer } from "@modelcontextprotocol/server";
import { APIError } from "payload";
import { z } from "zod";
import { relationId } from "../access/user";
import { collectionDetail } from "../newsroom/collections";
import { storyWorkspace, type ScreenContext } from "../newsroom/screen-models";
import { CANDIDATE_LIMIT, planningSearch, referenceFor, SEARCH_KINDS, SEARCH_LIMIT, type SearchKind } from "./planning-search";
import { toolMetadata } from "./tool-policy";
import { readAnnotations, type ToolResult } from "./write-tools";

const reference = z.object({ id: z.string(), title: z.string(), url: z.url() });
const searchableId = z.string().regex(new RegExp(`^(${SEARCH_KINDS.join("|")}):[1-9]\\d{0,9}$`));
const query = z.string().trim().min(2).max(120);
const read = (ctx: ScreenContext) => ({ req: ctx.req, overrideAccess: false as const, depth: 0 as const });
const filters = z.strictObject({
  query, kinds: z.array(z.enum(SEARCH_KINDS)).min(1).max(SEARCH_KINDS.length).optional(),
  updatedAfter: z.iso.datetime({ offset: true }).optional(), updatedBefore: z.iso.datetime({ offset: true }).optional(),
  limit: z.number().int().min(1).max(50).default(25), offset: z.number().int().min(0).max(200).default(0)
}).refine(i => !i.updatedAfter || !i.updatedBefore || Date.parse(i.updatedAfter) <= Date.parse(i.updatedBefore), "Choose a valid updated time range.");

function document(ctx: ScreenContext, origin: string, kind: SearchKind, id: number, title: string, lines: string[]) {
  return { ...referenceFor(ctx, origin, kind, id, title), text: [title, ...lines].join("\n").slice(0, 12000), metadata: { kind, planningOnly: true } };
}

/** Preserve the standard single-query citation contract for ChatGPT research.
 * A second tool provides filters and pagination without changing that schema. */
export function registerResearchTools(server: McpServer, origin: string, result: ToolResult) {
  server.registerTool("search", {
    title: "Search Byline for sources",
    description: "Find accessible story plans, Projects, tasks, appointments, production assignments, meetings, published calendar events and private coverage plans. Ranked by title relevance, then recency. Planning information only; use fetch for a citation-ready reference. Does not search article bodies, private notes or confidential reporting records.",
    inputSchema: z.strictObject({ query }),
    outputSchema: z.object({ results: z.array(reference) }),
    annotations: readAnnotations, _meta: toolMetadata()
  }, ({ query }) => result(async ctx => {
    const found = await planningSearch(ctx, query);
    return { results: found.candidates.slice(0, SEARCH_LIMIT).map(row => referenceFor(ctx, origin, row.kind, row.recordId, row.title)) };
  }));
  server.registerTool("newsroom_search", {
    title: "Search newsroom work",
    description: "Search authorized planning titles with optional resource kinds, last-updated time range and pagination. Returns typed IDs, links, status or timing where available. Use fetch for citation text or a native get tool for current details before edits. Results are bounded; narrow queries when incomplete. Does not search private notes, bodies or confidential reporting.",
    inputSchema: filters, annotations: readAnnotations, _meta: toolMetadata()
  }, input => result(async ctx => {
    const found = await planningSearch(ctx, input.query, input);
    const rows = found.candidates.slice(input.offset, input.offset + input.limit);
    const next = input.offset + rows.length;
    return {
      results: rows.map(row => ({ ...referenceFor(ctx, origin, row.kind, row.recordId, row.title), kind: row.kind, recordId: row.recordId, updatedAt: row.updatedAt, status: row.status ?? null, date: row.date ?? null })),
      nextOffset: next < found.candidates.length && next <= 200 ? next : null,
      incomplete: found.incomplete || (next < found.candidates.length && next > 200),
      candidateLimitPerRead: CANDIDATE_LIMIT
    };
  }));
  server.registerTool("fetch", {
    title: "Fetch a Byline source",
    description: "Retrieve a search reference with its canonical workspace URL and bounded planning text. Rechecks access to every record. Never returns draft copy, private briefs, source details, notes, transcripts, locations or poll responses.",
    inputSchema: z.strictObject({ id: searchableId }),
    outputSchema: reference.extend({ text: z.string(), metadata: z.object({ kind: z.string(), planningOnly: z.boolean() }) }),
    annotations: readAnnotations, _meta: toolMetadata()
  }, ({ id }) => result(async ctx => {
    const [kind, rawId] = id.split(":") as [SearchKind, string];
    const num = Number(rawId);
    if (num > 2147483647) throw new APIError("Invalid source ID.", 400);
    const doc = (title: string, lines: string[]) => document(ctx, origin, kind, num, title, lines);
    switch (kind) {
      case "story": {
        const { story, tasks, appointments } = await storyWorkspace(ctx, num);
        return doc(story.title, [
          `Workflow: ${story.workflow.id}`, `Publication: ${story.publicationState.id}`,
          `Deadline: ${story.deadline || "None"}`, `Planned publication: ${story.plannedPublication || "None"}`,
          ...tasks.slice(0, 20).map(t => `Task: ${t.title} (${t.state})`),
          ...appointments.slice(0, 20).map(a => `Appointment: ${a.title} (${a.status})`)
        ]);
      }
      case "collection": {
        const { collection } = await collectionDetail(ctx, num);
        return doc(collection.name, [`Type: ${collection.type}`, `Status: ${collection.status}`,
          `Start: ${collection.startDate || "None"}`, `End: ${collection.endDate || "None"}`,
          `Linked readable stories: ${collection.storyIds.slice(0, 50).join(", ")}`]);
      }
      case "task": {
        const row = await ctx.req.payload.findByID({ collection: "tasks", id: num, select: { title: true, state: true, due: true, priority: true }, ...read(ctx) });
        return doc(row.title, [`Status: ${row.state ?? "open"}`, `Priority: ${row.priority ?? "normal"}`, `Due: ${row.due ?? "None"}`]);
      }
      case "appointment": {
        const row = await ctx.req.payload.findByID({ collection: "appointments", id: num, select: { title: true, status: true, scheduleMode: true, startAt: true, endAt: true, windowStart: true, windowEnd: true }, ...read(ctx) });
        return doc(row.title, [`Status: ${row.status}`, `Schedule: ${row.scheduleMode}`,
          ...(row.scheduleMode === "exact" ? [`Start: ${row.startAt ?? "None"}`, `End: ${row.endAt ?? "None"}`] : row.scheduleMode === "window" ? [`Window: ${row.windowStart ?? ""} – ${row.windowEnd ?? ""}`] : ["Not scheduled"])]);
      }
      case "production": {
        const row = await ctx.req.payload.findByID({ collection: "production-assignments", id: num, select: { title: true, type: true, status: true, deadline: true }, ...read(ctx) });
        return doc(row.title, [`Type: ${row.type}`, `Status: ${row.status}`, `Deadline: ${row.deadline ?? "None"}`]);
      }
      case "meeting": {
        const row = await ctx.req.payload.findByID({ collection: "meetings", id: num, select: { title: true, status: true, series: true, startAt: true, endAt: true }, ...read(ctx) });
        return doc(row.title, [`Status: ${row.status}`, `Start: ${row.startAt}`, `End: ${row.endAt ?? "None"}`, `Series: ${row.series ?? "None"}`]);
      }
      case "event": {
        const row = await ctx.req.payload.findByID({ collection: "events", id: num, draft: false, select: { title: true, _status: true, eventStatus: true, startAt: true, endAt: true, allDay: true }, ...read(ctx) });
        if (row._status !== "published") throw new APIError("That event isn't on the calendar.", 404);
        const plans = await ctx.req.payload.find({ collection: "event-plans", where: { event: { equals: num } }, select: { decision: true }, limit: 1, ...read(ctx) });
        return doc(row.title, [`Status: ${row.eventStatus}`, `Start: ${row.startAt}`, `End: ${row.endAt ?? "None"}`, `All day: ${!!row.allDay}`, `Coverage: ${plans.docs[0]?.decision ?? "unplanned"}`]);
      }
      case "plan": {
        const row = await ctx.req.payload.findByID({ collection: "event-plans", id: num, select: { event: true, title: true, decision: true, startAt: true, endAt: true, allDay: true }, ...read(ctx) });
        // A linked plan has one canonical citation: event:<id>. Never reveal a
        // linked unpublished/deleted event or stale copied plan title.
        if (relationId(row.event) !== null) throw new APIError("Use the published event reference.", 404);
        return doc(row.title || "Untitled event", [`Coverage: ${row.decision}`, `Start: ${row.startAt ?? "None"}`, `End: ${row.endAt ?? "None"}`, `All day: ${!!row.allDay}`, "Private newsroom plan"]);
      }
    }
  }));
}
