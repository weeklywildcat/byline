// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Attribution, attributionLabel, initials } from "@byline/newsroom-ui/components/attribution";
import { NewsroomNavigateProvider } from "@byline/newsroom-ui/components/newsroom-link";
import { AdminPortalContext } from "@byline/newsroom-ui/lib/portal";
import { ActivityList } from "../../src/activity/ActivityList";
import type { ActivityEntry } from "../../src/activity/activity-model";

/**
 * Attribution reads like a co-authored commit: the person, and the app they
 * worked through. The app is a control of its own: hover, keyboard focus and
 * a tap all say "Performed via …". Nothing calls the change AI.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(async () => { await act(async () => root?.unmount()); root = null; document.body.innerHTML = ""; });

async function render(node: React.ReactNode, navigate?: (href: string) => void) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => { root!.render(<AdminPortalContext value={document.body}><NewsroomNavigateProvider value={navigate ?? null}>{node}</NewsroomNavigateProvider></AdminPortalContext>); });
  return host;
}

const gibson = { id: 1, name: "Gibson Bell", avatarUrl: null, href: "/admin/staff/1", active: true };
const via = (icon: "chatgpt" | "claude" | "generic", name: string) => ({ actor: gibson, origin: "integration" as const, application: { id: name.toLowerCase(), name, icon } });

describe("Attribution", () => {
  it("shows a direct change as the person alone, with initials when there's no picture, linked to their profile", async () => {
    const navigate = vi.fn();
    const host = await render(<Attribution value={{ actor: gibson, origin: "direct", application: null }} />, navigate);
    expect(host.querySelector("[data-slot=attribution]")?.getAttribute("aria-label")).toBe("Gibson Bell");
    expect(host.querySelector("[data-attribution=application]")).toBeNull();
    const link = host.querySelector<HTMLAnchorElement>("a[data-attribution=person]")!;
    expect(link.getAttribute("aria-label")).toBe("Gibson Bell: staff profile");
    expect(link.textContent).toBe("GB");
    await act(async () => link.click());
    expect(navigate).toHaveBeenCalledWith("/admin/staff/1");
  });

  it("puts ChatGPT's mark beside the person, as a control that says what it means", async () => {
    const host = await render(<Attribution value={via("chatgpt", "ChatGPT")} />);
    expect(host.querySelector("[data-slot=attribution]")?.getAttribute("aria-label")).toBe("Gibson Bell, via ChatGPT");
    const app = host.querySelector<HTMLButtonElement>("button[data-attribution=application]")!;
    expect(app.getAttribute("aria-label")).toBe("Performed via ChatGPT");
    expect(app.querySelector("[data-application-icon=chatgpt]")).not.toBeNull();
    expect(document.body.textContent).not.toMatch(/\bAI\b|sparkle/i);
    // A tap (a click) opens the explanation.
    await act(async () => app.click());
    expect(document.body.textContent).toContain("Performed via ChatGPT");
    expect(document.body.textContent).toContain("Gibson Bell made this change through ChatGPT");
  });

  it("uses Claude's mark for Claude and a generic one for any other app", async () => {
    const host = await render(<><Attribution value={via("claude", "Claude")} /><Attribution value={via("generic", "Newsroom Bot")} /></>);
    const apps = [...host.querySelectorAll<HTMLButtonElement>("button[data-attribution=application]")];
    expect(apps.map((app) => app.getAttribute("aria-label"))).toEqual(["Performed via Claude", "Performed via Newsroom Bot"]);
    expect(apps[0]!.querySelector("[data-application-icon=claude]")).not.toBeNull();
    expect(apps[1]!.querySelector("[data-application-icon=generic]")).not.toBeNull();
  });

  it("names Byline for its own work and who arranged it, and never invents a person", async () => {
    const host = await render(<>
      <Attribution value={{ actor: null, origin: "system", application: null, onBehalfOf: gibson }} />
      <Attribution value={{ actor: null, origin: "unknown", application: null }} />
    </>);
    const labels = [...host.querySelectorAll("[data-slot=attribution]")].map((node) => node.getAttribute("aria-label"));
    expect(labels).toEqual(["Byline, on a schedule Gibson Bell set", "A staff member"]);
    expect(attributionLabel({ actor: gibson, origin: "integration", application: null })).toBe("Gibson Bell");
  });

  it("makes initials from the first and last names, in any script", () => {
    expect(initials("Gibson Bell")).toBe("GB");
    expect(initials("  maya  de la Cruz ")).toBe("MC");
    expect(initials("Élodie")).toBe("É");
    expect(initials("")).toBe("?");
  });
});

describe("ActivityList", () => {
  it("writes natural sentences with linked records and the app avatar for integration work", async () => {
    const entries: ActivityEntry[] = [
      { id: "a:2", action: "review-submitted", category: "review", text: "submitted {subject} for review", occurredAt: "2026-12-07T15:00:00Z", actor: gibson, attribution: { origin: "integration", application: { id: "chatgpt", name: "ChatGPT", icon: "chatgpt" } }, subject: { kind: "story", id: 7, label: "Budget vote", href: "/admin/collections/stories/7" } },
      { id: "a:1", action: "milestone-reached", category: "projects", text: "completed a milestone in {subject}", occurredAt: "2026-12-07T14:00:00Z", actor: null, attribution: { origin: "unknown", application: null }, subject: { kind: "project", id: 3, label: "Election", href: "/admin/collections?collection=3" }, detail: "Posters up" }
    ];
    const host = await render(<ActivityList entries={entries} timezone="America/Chicago" now={new Date("2026-12-07T16:00:00Z")} />);
    const rows = [...host.querySelectorAll("[data-activity-id]")];
    expect(rows.map((row) => row.querySelector("[data-slot=item-title]")?.textContent)).toEqual(["Gibson Bell submitted Budget vote for review", "A staff member completed a milestone in Election"]);
    expect(rows[0]!.querySelector("a[href='/admin/collections/stories/7']")).not.toBeNull();
    expect(rows[0]!.querySelector("button[aria-label='Performed via ChatGPT']")).not.toBeNull();
    expect(rows[1]!.textContent).toContain("Posters up");
    expect(rows[0]!.querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-07T15:00:00Z");
  });

  it("says 'this story' inside the story it is about", async () => {
    const entries: ActivityEntry[] = [{ id: "v:9", action: "story-edited", category: "stories", text: "updated {subject}", occurredAt: "2026-12-07T15:00:00Z", actor: gibson, attribution: { origin: "direct", application: null }, subject: { kind: "story", id: 7, label: "Budget vote", href: "/x" } }];
    const host = await render(<ActivityList entries={entries} timezone="UTC" now={new Date("2026-12-07T16:00:00Z")} here={{ kind: "story", id: 7 }} />);
    expect(host.querySelector("[data-slot=item-title]")?.textContent).toBe("Gibson Bell updated this story");
  });
});
