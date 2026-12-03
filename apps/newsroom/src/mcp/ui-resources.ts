import type { McpServer } from "@modelcontextprotocol/server";
import type { McpAccess } from "./mutations";
import { hasCapability } from "./mutations";
import { MCP_POLL_RESULTS_SCOPE } from "./config";
import { uiResources } from "./tool-policy";

const MIME = "text/html;profile=mcp-app";
type View = keyof typeof uiResources;
const titles: Record<View, string> = {
  newsroom_today: "Newsroom dashboard",
  story_draft_get: "Working story preview",
  poll_results_get: "Poll results"
};

/** Static UI, no private data in resources. All values arrive from the already
 * authorized tool result and are rendered via textContent, never HTML. */
export function viewHtml(view: View) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
:root{color-scheme:light dark;font:15px system-ui,sans-serif}body{margin:0;padding:16px}h1{font-size:20px;margin:0 0 12px}h2{font-size:16px;margin:16px 0 8px}p{margin:8px 0}small,.muted{opacity:.7}input,select,button{font:inherit;color:inherit;background:transparent;border:1px solid #8888;border-radius:8px;padding:8px}label{display:block;margin-bottom:6px}ul{padding:0;list-style:none}li,.panel{border:1px solid #8885;border-radius:10px;padding:10px;margin:8px 0}strong{display:block}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit}progress{display:block;width:100%;height:12px;accent-color:#4b8cba}details{margin:12px 0}summary{cursor:pointer}#app{overflow-wrap:anywhere}
</style></head><body><h1>${titles[view]}</h1><p id="status" role="status">Waiting for the authorized Byline result…</p><div id="app"></div>
<script>
(() => {
  "use strict";
  const view = ${JSON.stringify(view)};
  const root = document.getElementById("app"), status = document.getElementById("status");
  let data = null, hostOrigin = null;
  function send(message) { if (window.parent !== window) window.parent.postMessage({ jsonrpc: "2.0", ...message }, hostOrigin === "null" ? "*" : hostOrigin || "*"); }
  function node(tag, text, parent = root) { const el = document.createElement(tag); if (text !== undefined) el.textContent = String(text); parent.append(el); return el; }
  function list(value) { return Array.isArray(value) ? value : []; }
  function showDashboard() {
    const sections = [["Stories", data.stories], ["Tasks", data.tasks], ["Appointments", data.appointments], ["Production", data.production]];
    node("p", "A bounded newsroom snapshot • " + (data.timezone || ""), root).className = "muted";
    if (list(data.failedSections).length) node("p", "Some sections could not be loaded.");
    const label = node("label","Filter stories and assignments"); const input = node("input", undefined, label); input.type = "search"; input.placeholder = "Search titles";
    const output = node("div");
    function filter() {
      output.replaceChildren();
      const query = input.value.toLowerCase();
      for (const [title, rows] of sections) {
        const matches = list(rows).filter(r => String(r.title || "").toLowerCase().includes(query));
        node("h2", title + " (" + matches.length + " shown)", output);
        if (!matches.length) node("p", "No matching items.", output);
        const ul = node("ul", undefined, output);
        for (const r of matches) { const li = node("li", undefined, ul); node("strong", r.title, li); node("small", [r.workflow || r.state || r.status || r.type, r.dueAt || r.deadline || r.startAt || r.windowStart].filter(Boolean).join(" • "), li); }
      }
    }
    input.addEventListener("input", filter); filter();
  }
  function showStory() {
    node("h2", data.headline); if (data.deck) node("p", data.deck);
    node("p", "Working draft · plain-text projection; not a publication preview.").className = "muted";
    if (data.textTruncated) node("p", "The returned draft text was truncated.");
    const details = node("details"); details.open = true; node("summary", "Article text", details); node("pre", data.bodyText || "No plain-text body available.", details);
  }
  function showPoll() {
    node("h2", data.title);
    if (data.suppressed) { node("p", "Results withheld to protect respondent privacy."); return; }
    node("p", String(data.responses ?? "—") + " responses · minimum group " + data.minimumGroup);
    if (data.possiblyTruncated) node("p", "This result may be truncated.");
    const label = node("label", "Filter questions"); const input = node("input", undefined, label); input.type = "search";
    const results = node("div");
    function filter() {
      results.replaceChildren();
      for (const q of list(data.questions).filter(q => String(q.label || "").toLowerCase().includes(input.value.toLowerCase()))) {
        const panel = node("section", undefined, results); panel.className = "panel"; node("strong", q.label || q.name, panel);
        if (q.suppressed) { node("p", q.reason || "Withheld", panel); continue; }
        if (q.base) node("small", "Answered: " + q.base.answered, panel);
        for (const c of list(q.choices)) { node("p", (c.label || c.value || c.name || "Choice") + ": " + c.count, panel); if (q.base && Number.isFinite(c.count) && q.base.answered > 0) { const bar = node("progress", undefined, panel); bar.max = q.base.answered; bar.value = c.count; bar.setAttribute("aria-label", String(c.label || c.name || "Choice")); } }
        if (q.numeric) node("p", "Mean: " + q.numeric.mean + " · Median: " + q.numeric.median, panel);
        if (q.confirmation) node("p", "Confirmed: " + q.confirmation.confirmed + " / " + q.confirmation.base, panel);
        for (const r of list(q.ranking)) node("p", (r.label || r.name || "Choice") + " · positions: " + list(r.positions).join(", "), panel);
      }
    }
    input.addEventListener("input", filter); filter();
    if (data.nextOffset != null) node("p", "More questions are available. Ask ChatGPT for the next results page.").className = "muted";
  }
  function render(result) {
    root.replaceChildren();
    if (!result || result.isError || !result.structuredContent) { status.textContent = "No authorized result available."; return; }
    data = result.structuredContent; status.textContent = "";
    if (view === "newsroom_today") showDashboard(); else if (view === "story_draft_get") showStory(); else showPoll();
  }
  window.addEventListener("message", event => {
    if (event.source !== window.parent || (hostOrigin && event.origin !== hostOrigin)) return;
    const msg = event.data;
    if (!msg || msg.jsonrpc !== "2.0") return;
    if (msg.id === 1 && msg.result && !hostOrigin) { hostOrigin = event.origin; send({ method: "ui/notifications/initialized" }); }
    if (msg.method === "ui/notifications/tool-result") render(msg.params);
  });
  // Host bridge (MCP Apps). No network requests, tool calls, or storage.
  send({ id: 1, method: "ui/initialize", params: { appInfo: { name: "Byline", version: "0.3.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" } });
  if (typeof ResizeObserver === "function") new ResizeObserver(() => {
    if (hostOrigin !== null) send({ method: "ui/notifications/size-changed", params: { height: document.documentElement.scrollHeight } });
  }).observe(document.body);
  if (window.openai?.toolOutput) render({ structuredContent: window.openai.toolOutput });
  window.addEventListener("openai:set_globals", event => { if (event.detail?.globals?.toolOutput) render({ structuredContent: event.detail.globals.toolOutput }); });
})();
</script></body></html>`;
}

export function registerUiResources(server: McpServer, access: McpAccess, origin: string) {
  for (const view of Object.keys(uiResources) as View[]) {
    if (view === "story_draft_get" && !access.write) continue;
    if (view === "poll_results_get" && !hasCapability(access, MCP_POLL_RESULTS_SCOPE)) continue;
    const uri = uiResources[view];
    const metadata = { ui: { domain: origin, csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } };
    server.registerResource(titles[view], uri, { mimeType: MIME, _meta: metadata }, async () => ({
      contents: [{ uri, mimeType: MIME, text: viewHtml(view), _meta: metadata }]
    }));
  }
}
