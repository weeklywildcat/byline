import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import BylinePage, { metadata } from "@/views/byline/page";
import OpenSourcePage from "@/views/open-source/page";
import { CODE_ROUTED_PAGE_SLUGS } from "@/lib/code-routes";

function render(page = <BylinePage />) {
  return new JSDOM(renderToStaticMarkup(page)).window.document;
}

describe("Byline for other newsrooms page", () => {
  it("is canonical, routed by code and linked from the open source page", () => {
    expect(metadata.alternates?.canonical).toBe("/byline/");
    expect(CODE_ROUTED_PAGE_SLUGS).toContain("byline");
    expect(render(<OpenSourcePage />).querySelector('a[href="/byline/"]')).not.toBeNull();
  });

  it("says Byline is not general yet and points to a fork", () => {
    const document = render();
    const text = document.querySelector("main")!.textContent!;

    expect(document.querySelectorAll("h1")).toHaveLength(1);
    expect(text).toContain("we haven’t made it general yet");
    expect(text).toContain("AI coding agent");
    expect(document.querySelector('a[href="https://github.com/weeklywildcat/byline/fork"]')).not.toBeNull();
  });

  it("names the license and what it leaves out", () => {
    const document = render();

    expect(document.querySelector('a[href="https://github.com/weeklywildcat/byline/blob/main/LICENSE"]')!.textContent).toBe("MIT license");
    expect(document.querySelector('a[href="https://github.com/weeklywildcat/byline/blob/main/NOTICE.md"]')).not.toBeNull();
  });

  it("has a section for every entry in its contents", () => {
    const document = render();
    const links = [...document.querySelectorAll(".about-contents a")];

    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(document.querySelector(`section${link.getAttribute("href")}`), link.textContent!).not.toBeNull();
    }
  });
});
