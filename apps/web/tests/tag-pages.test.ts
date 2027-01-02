import { describe, expect, it } from "vitest";
import { buildArticlePresentation } from "@/lib/article-presentation";
import type { ArchivePost, ArchiveTag } from "@/lib/public-content";
import { buildSitemapEntries } from "@/lib/sitemap";
import { getTagArchives } from "@/lib/tags";
import { category, post } from "./support/seo-fixtures";

const topic = (id: number, name: string, slug: string): ArchiveTag => ({ id, name, slug, count: 1, description: "", link: "", taxonomy: "post_tag" });
const budget = topic(11, "Budget", "budget");
const flag = topic(12, "Special Coverage", "special-coverage");
const satire = topic(13, "Cafeteria", "cafeteria");

function story(id: number, date: string, tags: ArchiveTag[], section = category(2, "News", "news")): ArchivePost {
  return post({ id, date, slug: `story-${id}`, categories: [section.id], tags: tags.map((tag) => tag.id), _embedded: { author: [], "wp:term": [[section], tags] } });
}

const older = story(1, "2026-10-01T10:00:00", [budget, flag]);
const newer = story(2, "2026-10-08T10:00:00", [budget]);
const joke = story(3, "2026-10-09T10:00:00", [budget, satire], category(9, "The Prowler", "the-prowler"));
const posts = [older, newer, joke];

describe("tag pages", () => {
  it("lists a topic's news stories newest first, without editorial flags or satire", () => {
    expect(getTagArchives(posts).map(({ tag, posts: listed }) => [tag.slug, listed.map(({ id }) => id)])).toEqual([["budget", [2, 1]]]);
  });

  it("links an article's topic only where that topic has a page", () => {
    const topics = (entry: ArchivePost) => buildArticlePresentation({ post: entry, allPosts: posts, contributors: [], author: null }).topics;

    expect(topics(older)).toEqual([{ id: "post_tag-11", name: "Budget", href: "/tag/budget/" }]);
    expect(topics(joke)).toEqual([
      { id: "post_tag-11", name: "Budget", href: "/tag/budget/" },
      { id: "post_tag-13", name: "Cafeteria" }
    ]);
  });

  it("puts each tag page in the sitemap", () => {
    const urls = buildSitemapEntries({
      siteUrl: "https://example.test", timeZone: "America/New_York", posts, categories: [], sectionSlugs: [], pages: [], contributors: [], coverages: [], features: { sports: false }
    }).map(({ url }) => url);

    expect(urls.filter((url) => url.includes("/tag/"))).toEqual(["https://example.test/tag/budget/"]);
  });
});
