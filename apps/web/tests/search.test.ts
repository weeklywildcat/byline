import { describe, expect, it } from "vitest";
import {
  ARCHIVE_SECTION,
  buildSearchFacets,
  countSections,
  getSearchTerms,
  getSearchUrl,
  highlightText,
  parseSearchUrlState,
  scoreSearchResult,
  searchIndex,
  searchPeople,
  termsOnlyInStory,
  type SearchIndexItem,
  type SearchUrlState
} from "@/lib/search";

function item(overrides: Partial<SearchIndexItem> = {}): SearchIndexItem {
  return {
    id: "story",
    kind: "story",
    title: "A story",
    excerpt: "A short excerpt",
    href: "/story/",
    category: "News",
    section: "news",
    sectionLabel: "News",
    author: "Alex Reporter",
    authorKey: "alex-reporter",
    topics: ["campus"],
    topicLabels: { campus: "Campus" },
    date: "January 1, 2026",
    sortDate: "2026-01-01T00:00:00Z",
    searchTokens: [],
    ...overrides
  };
}

const defaultState: SearchUrlState = {
  query: "",
  type: "all",
  section: "",
  author: "",
  topic: ""
};

describe("public search helpers", () => {
  it("keeps AND-match inclusion independent of query term order", () => {
    const items = [
      item({ id: "both", title: "Foo bar" }),
      item({ id: "foo-only", title: "Foo only" }),
      item({ id: "bar-only", title: "Bar only" })
    ];

    const fooBar = searchIndex(items, { ...defaultState, query: "foo bar" }).map((result) => result.id);
    const barFoo = searchIndex(items, { ...defaultState, query: "bar foo" }).map((result) => result.id);

    expect(fooBar).toEqual(["both"]);
    expect(barFoo).toEqual(["both"]);
    expect(scoreSearchResult(items[2], ["foo", "bar"])).toBe(Number.NEGATIVE_INFINITY);
  });

  it("supports a bounded typo match without replacing exact matches", () => {
    const results = searchIndex(
      [
        item({ id: "exact", title: "Football preview" }),
        item({ id: "typo", title: "Footbal notes" })
      ],
      { ...defaultState, query: "football" }
    );

    expect(results.map((result) => result.id)).toEqual(["exact", "typo"]);
  });

  it("keeps compact extra tokens searchable without duplicating display text", () => {
    const results = searchIndex(
      [item({ id: "team", kind: "team", title: "Football", searchTokens: ["gridiron", "football-varsity"] })],
      { ...defaultState, query: "gridiron" }
    );

    expect(results.map((result) => result.id)).toEqual(["team"]);
  });

  it("parses, validates, and serializes shareable search state", () => {
    const facets = buildSearchFacets([
      item(),
      item({ id: "second", author: "Morgan Editor", authorKey: "morgan-editor", topics: ["sports"] })
    ]);
    const state = parseSearchUrlState(
      "?q=Football%20  preview&type=story&section=news&author=alex-reporter&topic=campus&unknown=ignored",
      facets
    );

    expect(state).toEqual({
      query: "football preview",
      type: "story",
      section: "news",
      author: "alex-reporter",
      topic: "campus"
    });
    expect(getSearchUrl("/search/?utm_source=newsletter#results", state)).toBe(
      "/search/?utm_source=newsletter&q=football+preview&type=story&section=news&author=alex-reporter&topic=campus#results"
    );
    expect(parseSearchUrlState("?type=invalid&section=missing", facets)).toEqual(defaultState);
  });

  it("builds stable section, author, and topic facets", () => {
    const facets = buildSearchFacets([
      item(),
      item({ id: "second", section: "sports", sectionLabel: "Sports", author: "Alex Reporter", topics: ["campus", "soccer"] })
    ]);

    expect(facets.sections).toEqual([
      { value: "news", label: "News" },
      { value: "sports", label: "Sports" }
    ]);
    expect(facets.authors).toEqual([{ value: "alex-reporter", label: "Alex Reporter" }]);
    expect(facets.topics).toEqual([
      { value: "campus", label: "Campus" },
      { value: "soccer", label: "soccer" }
    ]);
  });

  it("exposes and matches individual contributors on multi-byline stories", () => {
    const multiByline = item({
      author: "Alex Reporter, Morgan Editor",
      authorKey: "alex-reporter,morgan-editor",
      authorOptions: [
        { value: "alex-reporter", label: "Alex Reporter" },
        { value: "morgan-editor", label: "Morgan Editor" }
      ]
    });
    const facets = buildSearchFacets([multiByline]);

    expect(facets.authors).toEqual([
      { value: "alex-reporter", label: "Alex Reporter" },
      { value: "morgan-editor", label: "Morgan Editor" }
    ]);
    expect(searchIndex([multiByline], { ...defaultState, author: "morgan-editor" })).toHaveLength(1);
  });

  const find = (items: SearchIndexItem[], query: string) => searchIndex(items, { ...defaultState, query }).map((result) => result.id);

  it("finds a score whole, whichever dash it was typed with", () => {
    const items = [item({ id: "score", title: "Wildcats win 63–0" }), item({ id: "other", title: "Lost 3-0 in week 63" })];
    expect(getSearchTerms("63—0")).toEqual(["63-0"]);
    expect(find(items, "63-0")).toEqual(["score"]);
    expect(highlightText("Wildcats win 63–0", ["63-0"]).at(-1)).toEqual({ text: "63–0", matched: true });
  });

  it("ignores accents and filler words, unless filler is all there is", () => {
    expect(find([item({ id: "cafe", title: "The café reopens" })], "cafe")).toEqual(["cafe"]);
    expect(find([item({ id: "band", title: "Marching band" })], "the band")).toEqual(["band"]);
    expect(getSearchTerms("the")).toEqual(["the"]);
  });

  it("matches one or two letters only at the start of a word", () => {
    expect(find([item({ id: "jv", title: "JV opens the season" }), item({ id: "no", title: "Cartoon art", category: "Art", sectionLabel: "Art" })], "jv")).toEqual(["jv"]);
    expect(highlightText("Cart art", ["ar"])).toEqual([{ text: "Cart ", matched: false }, { text: "ar", matched: true }, { text: "t", matched: false }]);
  });

  it("finds words inside the story, below a title match, and says so", () => {
    const inside = item({ id: "inside", words: "emerald gym tournament" });
    expect(find([inside, item({ id: "title", title: "Emerald falls" })], "emerald")).toEqual(["title", "inside"]);
    expect(find([inside], "emreald")).toEqual([]);
    expect(termsOnlyInStory(inside, ["emerald", "story"])).toEqual(["emerald"]);
  });

  it("returns every match, with archives after stories and counted apart", () => {
    const stories = Array.from({ length: 30 }, (_, id) => item({ id, title: `Report ${id}`, words: "football" }));
    const archive = item({ id: "archive", kind: "archive", title: "Football Archive", section: ARCHIVE_SECTION, sectionLabel: "Archives" });
    expect(find([archive, ...stories], "football")).toHaveLength(31);
    expect(find([archive, ...stories], "football").at(-1)).toBe("archive");
    expect(Object.fromEntries(countSections([archive, ...stories]))).toEqual({ news: 30, archives: 1 });
  });

  it("offers people by name, allowing a slip", () => {
    const people = ["Alex Reporter", "Morgan Editor"].map((name) => ({ name, role: "", href: "/", storyCount: 1 }));
    expect(searchPeople(people, "morgan").map(({ name }) => name)).toEqual(["Morgan Editor"]);
    expect(searchPeople(people, "morgn editor").map(({ name }) => name)).toEqual(["Morgan Editor"]);
    expect(searchPeople(people, "")).toEqual([]);
    expect(searchPeople(people, "football")).toEqual([]);
  });

  it("returns safe text pieces for highlighting instead of HTML", () => {
    expect(highlightText("<foo> & bar", ["foo"])).toEqual([
      { text: "<", matched: false },
      { text: "foo", matched: true },
      { text: "> & bar", matched: false }
    ]);
  });
});
