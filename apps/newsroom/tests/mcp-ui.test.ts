// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { viewHtml } from "../src/mcp/ui-resources";

function mount(view: Parameters<typeof viewHtml>[0]) {
  const doc = document;
  const html = viewHtml(view);
  doc.body.innerHTML = html.split("<body>")[1].split("<script>")[0];
  const script = html.match(/<script>([\s\S]*)<\/script>/)![1];
  const host = { postMessage() {} };
  const listeners = new Map<string, (event: object) => void>();
  const sandbox = { parent: host, addEventListener: (name: string, listener: (event: object) => void) => listeners.set(name, listener) };
  new Function("window", "document", script)(sandbox, doc);
  const deliver = (data: object, origin = "https://chatgpt.com") => listeners.get("message")!({ source: host, origin, data: { jsonrpc: "2.0", ...data } });
  deliver({ id: 1, result: {} });
  return { doc, result: (data: object, origin?: string) => deliver({ method: "ui/notifications/tool-result", params: { structuredContent: data } }, origin) };
}
afterEach(() => { document.body.replaceChildren(); });

describe("MCP Apps rendering", () => {
  it("filters authorized results and treats newsroom text literally", () => {
    const { doc, result } = mount("newsroom_today");
    result({ stories: [{ title: "<img src=x onerror=alert(1)>", workflow: "review" }, { title: "School board", workflow: "drafting" }], tasks: [], appointments: [], production: [] });
    expect(doc.body.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(doc.querySelector("img")).toBeNull();
    const input = doc.querySelector("input")!;
    input.value = "school";
    input.dispatchEvent(new Event("input"));
    expect(doc.body.textContent).toContain("School board");
    expect(doc.body.textContent).not.toContain("onerror");
    result({ stories: [{ title: "Untrusted host result" }] }, "https://evil.example.test");
    expect(doc.body.textContent).not.toContain("Untrusted host result");
  });
  it("renders an expandable, plain-text draft", () => {
    const { doc, result } = mount("story_draft_get");
    result({ headline: "My draft", deck: "A deck", bodyText: "<script>unsafe</script>", textTruncated: true });
    expect(doc.querySelector("details")?.open).toBe(true);
    expect(doc.querySelector("pre")?.textContent).toBe("<script>unsafe</script>");
    expect(doc.body.textContent).toContain("truncated");
  });
  it("renders charts only for unsuppressed poll cells", () => {
    const { doc, result } = mount("poll_results_get");
    result({ title: "Student survey", responses: 20, minimumGroup: 5, questions: [
      { label: "Question 1", choices: [{ label: "Yes", count: 10 }], base: { answered: 20 } },
      { label: "Question 2", suppressed: true, reason: "Too few responses", choices: [{ label: "SECRET", count: 1 }] }
    ] });
    expect(doc.querySelector("progress")?.value).toBe(10);
    expect(doc.body.textContent).toContain("Too few responses");
    expect(doc.body.textContent).not.toContain("SECRET");
    result({ title: "Student survey", suppressed: true, questions: [{ label: "SECRET" }] });
    expect(doc.querySelector("progress")).toBeNull();
    expect(doc.body.textContent).not.toContain("SECRET");
  });
});
