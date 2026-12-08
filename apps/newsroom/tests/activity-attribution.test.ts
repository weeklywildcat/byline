import { describe, expect, it } from "vitest";
import { actAsScheduledJob, actorFor, actThroughApplication, applicationIdentity, attributionData, attributionFor, storedAttribution } from "../src/activity/attribution";
import { ACTIVITY_CATALOG, LOGGED_ACTIONS, OPEN_ACTIONS, REPORTING_ACTIONS, actionsIn } from "../src/activity/catalog";
import { decodeCursor, encodeCursor, parseFeedQuery } from "../src/activity/feed";
import { contributionKey, tallyContributions } from "../src/activity/profile";
import { ACTIVITY_CATEGORIES } from "@byline/newsroom-screens/activity/activity-model";

/** The attribution trust model (docs/newsroom-activity.md#trust-model) and the feed's pure parts. */

const user = { id: 4, collection: "users", role: "staff" };
const req = (context: Record<string, unknown> = {}, signedIn = true) => ({ user: signedIn ? user : null, context } as never);

describe("application identity", () => {
  it("knows ChatGPT by its metadata-document registration and Claude only by Claude-only redirects", () => {
    expect(applicationIdentity({ id: "https://chatgpt.com/oauth/x", name: "ChatGPT", redirectUris: ["https://chatgpt.com/cb"], metadataUrl: "https://chatgpt.com/oauth/x" })).toEqual({ id: "https://chatgpt.com/oauth/x", name: "ChatGPT", icon: "chatgpt" });
    expect(applicationIdentity({ id: "claude", name: "Claude", redirectUris: ["https://claude.ai/api/mcp/auth_callback"] }).icon).toBe("claude");
    // One redirect elsewhere and it's no longer provably Claude's connector.
    expect(applicationIdentity({ id: "mixed", name: "Claude", redirectUris: ["https://claude.ai/cb", "https://evil.example/cb"] }).icon).toBe("generic");
    expect(applicationIdentity({ id: "http", name: "Claude", redirectUris: ["http://claude.ai/cb"] }).icon).toBe("generic");
    expect(applicationIdentity({ id: "ops", name: "Ops tool", redirectUris: ["https://ops.example/cb"] }).icon).toBe("generic");
    // The operator's explicit choice wins.
    expect(applicationIdentity({ id: "ops", name: "Ops", redirectUris: [], icon: "claude" }).icon).toBe("claude");
  });

  it("bounds what it keeps", () => {
    const app = applicationIdentity({ id: "x".repeat(300), name: ` ${"n".repeat(300)} `, redirectUris: [] });
    expect(app.id).toHaveLength(100);
    expect(app.name).toHaveLength(100);
    expect(applicationIdentity({ id: "a", name: "   ", redirectUris: [] }).name).toBe("Connected app");
  });
});

describe("attribution", () => {
  it("is direct for a signed-in person, integration only when the MCP transport marked the request", () => {
    expect(attributionFor(req())).toEqual({ origin: "direct", application: null, onBehalfOf: null });
    const marked = req();
    actThroughApplication(marked, { id: "chatgpt", name: "ChatGPT", icon: "chatgpt" });
    expect(attributionFor(marked)).toMatchObject({ origin: "integration", application: { id: "chatgpt", name: "ChatGPT" } });
    expect(attributionData(marked)).toEqual({ origin: "integration", application: { clientId: "chatgpt", name: "ChatGPT", icon: "chatgpt" } });
    expect(actorFor(marked)).toBe(4);
  });

  it("ignores anything else that claims to be an app", () => {
    // Malformed context (not what the transport writes) and a self-declared client name both read as direct.
    expect(attributionFor(req({ bylineIntegration: { id: "chatgpt", name: "ChatGPT", icon: "openai" } })).origin).toBe("direct");
    expect(attributionFor(req({ clientInfo: { name: "ChatGPT" }, application: "ChatGPT" })).origin).toBe("direct");
  });

  it("is Byline's own work for a scheduled publication, with the scheduler kept apart from the actor", () => {
    const job = req();
    actAsScheduledJob(job, 9);
    expect(attributionFor(job)).toEqual({ origin: "system", application: null, onBehalfOf: 9 });
    expect(actorFor(job)).toBeNull();
    expect(attributionFor(req({}, false))).toEqual({ origin: "system", application: null, onBehalfOf: null });
  });

  it("reads records from before attribution as unknown, and an app only on integration records", () => {
    expect(storedAttribution(null, null)).toEqual({ origin: "unknown", application: null });
    expect(storedAttribution("direct", { clientId: "chatgpt", name: "ChatGPT", icon: "chatgpt" })).toEqual({ origin: "direct", application: null });
    expect(storedAttribution("integration", { clientId: "gone-app", name: "Old tool", icon: "something" })).toEqual({ origin: "integration", application: { id: "gone-app", name: "Old tool", icon: "generic" } });
  });
});

describe("activity catalog", () => {
  it("files every action under a known category and keeps reporting material out of open actions", () => {
    for (const [action, entry] of Object.entries(ACTIVITY_CATALOG)) {
      expect(ACTIVITY_CATEGORIES, action).toContain(entry.category);
      expect(entry.text, action).toMatch(/\{subject\}/);
    }
    expect(LOGGED_ACTIONS).not.toContain("story-edited");
    expect(REPORTING_ACTIONS.some((action) => OPEN_ACTIONS.includes(action))).toBe(false);
    expect(actionsIn("data")).toEqual(["poll-created", "poll-published", "data-project-created", "data-project-published"]);
  });
});

describe("feed cursor and query", () => {
  it("round-trips a cursor and refuses a forged one", () => {
    const cursor = { at: "2026-12-07T15:00:00.000Z", rank: 1 as const, id: 42 };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor(null)).toBeNull();
    for (const bad of ["nope", Buffer.from(JSON.stringify(["x", 1, 1])).toString("base64url"), Buffer.from(JSON.stringify(["2026-12-07T00:00:00Z", 3, 1])).toString("base64url"), Buffer.from(JSON.stringify(["2026-12-07T00:00:00Z", 1, -1])).toString("base64url")]) {
      expect(() => decodeCursor(bad)).toThrow(/no longer available/);
    }
  });

  it("parses filters strictly and bounds the page size", () => {
    const query = parseFeedQuery(new URLSearchParams("scope=mine&person=3&category=media&from=2026-12-01&to=2026-12-07&limit=500"));
    expect(query).toMatchObject({ scope: "mine", person: 3, category: "media", from: "2026-12-01", to: "2026-12-07", limit: 50, cursor: null });
    expect(parseFeedQuery(new URLSearchParams("")).limit).toBe(25);
    expect(() => parseFeedQuery(new URLSearchParams("person=-1"))).toThrow();
    expect(() => parseFeedQuery(new URLSearchParams("category=likes"))).toThrow();
    expect(() => parseFeedQuery(new URLSearchParams("from=12/01/2026"))).toThrow();
    expect(() => parseFeedQuery(new URLSearchParams("from=2026-12-07&to=2026-12-01"))).toThrow();
  });
});

describe("contributions", () => {
  it("counts what was worked on each day, not how many saves it took", () => {
    const day = "2026-12-07";
    const rows = [
      ...Array.from({ length: 40 }, () => ({ category: "stories" as const, day, key: contributionKey("stories", day, { action: "story-edited", story: 7 }) })),
      { category: "stories" as const, day, key: contributionKey("stories", day, { action: "story-edited", story: 8 }) },
      ...Array.from({ length: 25 }, (_, index) => ({ category: "media" as const, day, key: contributionKey("media", day, { action: "media-uploaded", subject: "media", recordId: index + 1 }) })),
      { category: "projects" as const, day, key: contributionKey("projects", day, { action: "milestone-reached", project: 3, subject: "milestone", recordKey: "m1" }) },
      { category: "projects" as const, day, key: contributionKey("projects", day, { action: "decision-recorded", project: 3, subject: "decision", recordKey: "d1" }) },
      { category: "stories" as const, day: "2026-12-08", key: contributionKey("stories", "2026-12-08", { action: "story-edited", story: 7 }) }
    ];
    const { days, totals } = tallyContributions(rows);
    expect(days).toEqual([
      { day: "2026-12-07", count: 5, categories: { stories: 2, media: 1, projects: 2 } },
      { day: "2026-12-08", count: 1, categories: { stories: 1 } }
    ]);
    expect(totals).toEqual({ stories: 3, media: 1, projects: 2 });
  });
});
