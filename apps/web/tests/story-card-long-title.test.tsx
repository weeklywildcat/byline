import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { StoryCard, type StoryView } from "@byline/ui";

const story: StoryView = {
  id: 1, title: "", href: "/story/", deck: "", deckIsHtml: false, isoDate: "2026-12-31", displayDate: "December 31, 2026",
  readingTime: null, category: null, author: null, image: null
};
const render = (title: string) => renderToStaticMarkup(<StoryCard variant="lead" fallbackAuthorName="Staff" story={{ ...story, title }} />);

describe("long headlines", () => {
  it("marks only headlines too long for the largest size", () => {
    expect(render("Ninety Six basketball goes 2-3 in holiday tournaments")).not.toContain("home-story-long-title");
    expect(render("Ninety Six school board approves $42 million plan to replace the high school gym")).toContain("home-story-long-title");
  });
});
