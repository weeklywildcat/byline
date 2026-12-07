import type { McpServer } from "@modelcontextprotocol/server";
import { APIError } from "payload";
import { z } from "zod";
import { scopeManages, scopeParticipates, storyScope } from "../access/story-context";
import { collectionDetail, collectionList } from "../newsroom/collections";
import { searchStories, storyWorkspace, type ScreenContext } from "../newsroom/screen-models";
import { toolMetadata } from "./tool-policy";
import { readAnnotations, type ToolResult } from "./write-tools";

const reference = z.object({ id: z.string(), title: z.string(), url: z.url() });
const searchableId = z.string().regex(/^(story|collection):[1-9]\d{0,9}$/);
const storyUrl = (ctx: ScreenContext, origin: string, id: number) => new URL(`${ctx.admin}/collections/stories/${id}`, origin).href;
const collectionUrl = (ctx: ScreenContext, origin: string, id: number) => new URL(`${ctx.admin}/collections?collection=${id}`, origin).href;
const entry = (kind: "story" | "collection", id: number, title: string, url: string) => ({ id: `${kind}:${id}`, title, url });

/** Standard ChatGPT search/fetch: stable, typed identifiers and resolvable
 * newsroom URLs, using the same planning-only access as byline:read. */
export function registerResearchTools(server: McpServer, origin: string, result: ToolResult) {
  server.registerTool("search", {
    title: "Search Byline for sources",
    description: "Search accessible newsroom story plans and reporting collections for citation-ready references. Planning information only; use fetch to retrieve a result. Does not search article bodies or confidential reporting records.",
    inputSchema: z.strictObject({ query: z.string().trim().min(2).max(100) }),
    outputSchema: z.object({ results: z.array(reference) }),
    annotations: readAnnotations, _meta: toolMetadata()
  }, ({ query }) => result(async (ctx) => {
    const [scope, stories, collections] = await Promise.all([
      storyScope(ctx.req), searchStories(ctx, query),
      collectionList(ctx, { search: query, view: "all", type: "", status: "", person: null, sort: "updated", page: 1, limit: 12 })
    ]);
    return { results: [
      ...stories.stories.filter((s) => scopeManages(scope, s.id) || scopeParticipates(scope, s.id)).map((s) => entry("story", s.id, s.title, storyUrl(ctx, origin, s.id))),
      ...collections.collections.map((c) => entry("collection", c.id, c.name, collectionUrl(ctx, origin, c.id)))
    ] };
  }));
  server.registerTool("fetch", {
    title: "Fetch a Byline source",
    description: "Retrieve a story or collection reference returned by search, with a stable citation URL and bounded planning text. Each lookup rechecks access. Never returns drafts, private briefs, sources, transcripts, or poll responses.",
    inputSchema: z.strictObject({ id: searchableId }),
    outputSchema: reference.extend({ text: z.string(), metadata: z.object({ kind: z.string(), planningOnly: z.boolean() }) }),
    annotations: readAnnotations, _meta: toolMetadata()
  }, ({ id }) => result(async (ctx) => {
    const [kind, rawId] = id.split(":");
    const num = Number(rawId);
    if (num > 2147483647) throw new APIError("Invalid source ID.", 400);
    if (kind === "story") {
      const { story, tasks, appointments } = await storyWorkspace(ctx, num);
      const text = [
        story.title, `Workflow: ${story.workflow.id}`, `Publication: ${story.publicationState.id}`,
        `Deadline: ${story.deadline || "None"}`, `Planned publication: ${story.plannedPublication || "None"}`,
        ...tasks.slice(0, 20).map((t) => `Task: ${t.title} (${t.state})`),
        ...appointments.slice(0, 20).map((a) => `Appointment: ${a.title} (${a.status})`)
      ].join("\n");
      return { ...entry("story", num, story.title, storyUrl(ctx, origin, num)), text: text.slice(0, 12000), metadata: { kind, planningOnly: true } };
    }
    const { collection } = await collectionDetail(ctx, num);
    const text = [collection.name, `Type: ${collection.type}`, `Status: ${collection.status}`,
      `Start: ${collection.startDate || "None"}`, `End: ${collection.endDate || "None"}`,
      `Linked stories: ${collection.storyIds.slice(0, 50).join(", ")}`].join("\n");
    return { ...entry("collection", num, collection.name, collectionUrl(ctx, origin, num)), text, metadata: { kind, planningOnly: true } };
  }));
}
