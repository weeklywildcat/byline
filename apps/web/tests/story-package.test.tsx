import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { isLongTitleHtml } from "../../../packages/ui/src/long-title";

vi.mock("@/components/StoryTeaser", () => ({
  StoryTeaser: ({ variant, priority }: { variant: string; priority?: boolean }) => <i data-story={variant} data-first={priority ? "" : undefined} />,
}));
const { StoryPackage, wideCardCount } = await import("@/components/StoryPackage");

const render = (count: number) => renderToStaticMarkup(<StoryPackage posts={Array.from({ length: count }, (_, id) => ({ id })) as never} priority />);

describe("story package", () => {
  it("fills every row, whatever the number of stories", () => {
    for (let cards = 2; cards <= 40; cards += 1) {
      const wide = wideCardCount(cards);
      expect(wide % 2).toBe(0);
      expect((cards - wide) % 3).toBe(0);
    }
  });

  it("leads with the newest story, except when two would leave one alone", () => {
    expect(render(1)).not.toContain("story-rows");
    expect(render(2)).not.toContain('data-story="lead"');
    expect(render(2)).toContain("story-rows-wide-2");
    expect(render(7)).toContain('data-story="lead"');
    expect(render(7)).toContain("story-rows-wide-0");
  });

  it("shows suggestions as equals", () => {
    expect(renderToStaticMarkup(<StoryPackage posts={[{ id: 1 }, { id: 2 }, { id: 3 }] as never} leads={false} />)).not.toContain('data-story="lead"');
  });

  it("loads only the opening photograph early", () => {
    for (const count of [1, 2, 7]) expect(render(count).match(/data-first/g)).toHaveLength(1);
  });
});

describe("long titles in HTML", () => {
  it("counts what the reader sees", () => {
    expect(isLongTitleHtml(`<em class="${"x".repeat(90)}">Short</em>`)).toBe(false);
    expect(isLongTitleHtml("&rsquo;".repeat(70))).toBe(false);
    expect(isLongTitleHtml("&rsquo;".repeat(71))).toBe(true);
    expect(isLongTitleHtml("a & b ".repeat(12))).toBe(true);
  });
});
