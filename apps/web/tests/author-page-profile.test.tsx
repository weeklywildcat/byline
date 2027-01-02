import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ posts: [] as unknown[], shortBio: "" }));
vi.mock("@/lib/public-content", () => ({
  getContributorBySlug: async () => ({
    id: 99,
    name: "Quiet Writer",
    slug: "quiet",
    description: "Public biography",
    bylineProfile: { pronouns: "they/them", shortBio: state.shortBio },
  }),
  getContributorDescription: () => "Public biography",
  getContributorHref: () => "/author/quiet/",
  getContributorPhoto: () => null,
  getContributorRole: () => "Staff writer",
  getContributorSocialLinks: () => [
    { label: "Website", href: "https://example.test/quiet" },
  ],
  getPostsByContributor: async () => state.posts,
  isGuestContributor: () => false,
}));
vi.mock("@/lib/content", () => ({
  filterVisibleContentPosts: (posts: unknown[]) => posts,
}));
vi.mock("@/components/StoryTeaser", () => ({
  StoryTeaser: ({ variant }: { variant: string }) => <i data-story={variant} />,
}));
vi.mock("@/lib/seo", () => ({
  buildPageMetadata: (input: Record<string, unknown>) => input,
  getBreadcrumbSchema: () => ({}),
  getProfilePageSchema: () => ({
    mainEntity: { "@type": "Person", name: "Quiet Writer" },
  }),
  serializeJsonLd: (value: unknown) => JSON.stringify(value),
}));
const { default: AuthorPage, getMetadata } = await import(
  "../views/author/[slug]/page"
);
describe("Author route keeps metadata and story ownership after presentation extraction", () => {
  it("keeps an empty author usable and noindexed", async () => {
    state.posts = [];
    expect(
      await getMetadata({ params: Promise.resolve({ slug: "quiet" }) }),
    ).toMatchObject({ noIndex: true, type: "profile", path: "/author/quiet/" });
    const html = renderToStaticMarkup(
      await AuthorPage({ params: Promise.resolve({ slug: "quiet" }) }),
    );
    expect(html).toContain("No published stories");
    expect(html).toContain("author-avatar-fallback");
    expect(html).toContain("they/them");
    expect(html).toContain("https://example.test/quiet");
    expect(html).toContain("author-json-ld");
  });
  it("prints one text once when it is both the short bio and the full bio", async () => {
    state.posts = [];
    state.shortBio = "Public biography";
    const html = renderToStaticMarkup(await AuthorPage({ params: Promise.resolve({ slug: "quiet" }) }));
    state.shortBio = "";
    expect(html.match(/Public biography/g)).toHaveLength(1);
    expect(html).not.toContain("author-about");
  });
  it.each([[1, 1, 0], [2, 0, 2], [3, 1, 2], [4, 1, 3]])("lays out %i stories as %i lead and %i cards", async (count, leads, cards) => {
    state.posts = Array.from({ length: count }, (_, id) => ({ id }));
    const html = renderToStaticMarkup(await AuthorPage({ params: Promise.resolve({ slug: "quiet" }) }));
    expect(html.split('data-story="lead"')).toHaveLength(leads + 1);
    expect(html.split('data-story="standard"')).toHaveLength(cards + 1);
  });
  it("allows indexing once a visible story exists", async () => {
    state.posts = [{ id: 1 }];
    expect(
      await getMetadata({ params: Promise.resolve({ slug: "quiet" }) }),
    ).toMatchObject({ noIndex: false });
  });
});
