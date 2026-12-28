import { MCP_SCOPE, MCP_WRITE_SCOPE, MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_POLLS_SCOPE, MCP_POLL_RESULTS_SCOPE, type AdvancedScope } from "./config";
import type { McpAccess } from "./mutations";

export const uiResources = {
  newsroom_today: "ui://byline/newsroom-dashboard.html",
  story_draft_get: "ui://byline/story-preview.html",
  poll_results_get: "ui://byline/poll-results.html"
} as const;

export function toolMetadata(write = false, scopes: AdvancedScope | AdvancedScope[] = [], name?: string) {
  const required = Array.isArray(scopes) ? scopes : [scopes];
  const resourceUri = uiResources[name as keyof typeof uiResources];
  return {
    securitySchemes: [{ type: "oauth2", scopes: [MCP_SCOPE, ...(write || required.length ? [MCP_WRITE_SCOPE] : []), ...required] }],
    ...(resourceUri ? { ui: { resourceUri } } : {})
  };
}

const writeReads = new Set(["story_readiness", "story_history_list", "story_history_get", "story_review_get", "media_list", "story_passages_get", "story_versions_compare", "story_suggestions_list"]);
const reportingReads = new Set(["event_plan_notes_get", "meeting_notes_get", "project_decisions_list", "collection_reporting_get", "story_resources_list", "reporting_files_list", "reporting_transcripts_list", "reporting_transcript_get", "story_notes_list", "sources_list", "reporting_notes_list"]);
const publishReads = new Set(["front_page_get", "story_distribution_get", "distribution_get", "story_corrections_list", "story_live_desk"]);
export function expandedReadMetadata(name: string) {
  return toolMetadata(writeReads.has(name), reportingReads.has(name) ? MCP_REPORTING_SCOPE : publishReads.has(name) ? MCP_PUBLISH_SCOPE : [], name);
}
export function pollReadMetadata(name: string, access: McpAccess) {
  return toolMetadata(true, name === "poll_results_get" || (name === "polls_list" && !access.pollsEnabled) ? MCP_POLL_RESULTS_SCOPE : MCP_POLLS_SCOPE, name);
}
const adminOnly = new Set(["collection_delete", "poll_delete"]);
const editorOnly = new Set(["event_plan_create", "event_plan_update", "event_plan_acknowledge_change", "event_plan_delete", "meeting_create", "meeting_update", "meeting_schedule_next", "story_publish", "story_unpublish", "story_schedule_publication", "story_live_control", "story_trash", "poll_create", "poll_draft_replace", "poll_draft_edit", "poll_draft_validate", "poll_settings_update", "poll_publish", "poll_public_link_get", "poll_location_save"]);

/** Global role restrictions only; native record-level guards always remain in
 * the handlers. A guest has no role and sees the configured capability catalog. */
export function discoverable(name: string, access: McpAccess) {
  if (!access.role) return true;
  if (adminOnly.has(name)) return access.role === "administrator";
  if (editorOnly.has(name) || name.startsWith("front_page_")) return access.role !== "staff";
  return true;
}
