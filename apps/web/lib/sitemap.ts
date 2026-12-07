import siteConfig from "@byline/site/config";
import { nativeStory } from "./native-snapshot";
import { publicPageHref } from "./native-archive-views";
import { CODE_ROUTED_PAGE_SLUGS } from "@/lib/code-routes";
import { BEHIND_THE_SCENES } from "@/lib/behind-the-scenes";
import { THE_PROWLER } from "@/lib/the-prowler";
import { filterGeneralEditorialPosts, getBehindTheScenesPosts, getProwlerPosts } from "@/lib/content";
import { getWordPressInstant } from "@/lib/dates";
import { getPostSitemapImages } from "@/lib/sitemap-images";
import { getVideoStories } from "@/lib/story-video";
import type { SitemapEntry } from "@/lib/metadata";
import {
  contributorHasProfilePage,
  getContributorHref,
  getCoverageHref,
  getCategoryHref,
  getPageIndexing,
  getPostContributors,
  getPostHref,
  getPostLiveCoverage,
  getPostRouteParts,
  isGuestContributor,
  type ArchiveCategory,
  type ArchiveContributor,
  type ArchiveCoverage,
  type ArchivePage,
  type ArchivePost
} from "@/lib/public-content";

export type SitemapInput = {
  /** Public origin without a trailing slash. */
  siteUrl: string;
  timeZone: string;
  /** Only stories that are publicly visible (the caller applies the visibility filter). */
  posts: ArchivePost[];
  categories: ArchiveCategory[];
  /** Section slugs in display order; categories outside this list are appended. */
  sectionSlugs: string[];
  pages: ArchivePage[];
  contributors: ArchiveContributor[];
  coverages: ArchiveCoverage[];
  features: { sports: boolean };
};

/**
 * Pages that exist as routes and belong in search results but are not CMS
 * Pages (or are Pages whose route is owned by the application). Sports
 * redirect sources, search, 404 and internal CMS pages are deliberately absent.
 */
const APPLICATION_PAGES: Array<{ path: string; changeFrequency: SitemapEntry["changeFrequency"]; priority: number }> = [
  { path: "/staff/", changeFrequency: "weekly", priority: 0.6 },
  { path: "/stories/", changeFrequency: "daily", priority: 0.7 },
  { path: "/corrections/", changeFrequency: "weekly", priority: 0.5 },
  { path: "/media-kit/", changeFrequency: "monthly", priority: 0.5 },
  { path: "/open-source/", changeFrequency: "monthly", priority: 0.4 },
  ...CODE_ROUTED_PAGE_SLUGS.filter((slug) => slug !== BEHIND_THE_SCENES.pageSlug && slug !== THE_PROWLER.pageSlug).map((slug) => ({ path: `/${slug}/`, changeFrequency: "monthly" as const, priority: 0.5 })),
  // Phase 0 spike: pages the selected site owns (those replacing an engine route are already listed).
  ...siteConfig.pages.filter((page) => !CODE_ROUTED_PAGE_SLUGS.some((slug) => page.pattern === `/${slug}/`)).map((page) => ({ path: page.pattern, changeFrequency: "monthly" as const, priority: 0.5 }))
];

function modifiedAt(item: { modified?: string; modified_gmt?: string }, timeZone: string) {
  return getWordPressInstant({ gmt: item.modified_gmt, local: item.modified }, timeZone) ?? undefined;
}

function latest(dates: Array<Date | undefined>) {
  return dates.reduce<Date | undefined>((current, date) => (date && (!current || date > current) ? date : current), undefined);
}

function contributorKey(contributor: ArchiveContributor) {
  return `${isGuestContributor(contributor) ? "guest" : "user"}:${contributor.id}`;
}

/** Whether an author page has anything to show. Pages without stories are marked noindex, so they are not listed. */
export function contributorIsIndexable(contributor: ArchiveContributor, posts: ArchivePost[]) {
  const key = contributorKey(contributor);

  return contributorHasProfilePage(contributor) && posts.some((post) => getPostContributors(post).some((candidate) => contributorKey(candidate) === key));
}

export function buildSitemapEntries(input: SitemapInput): SitemapEntry[] {
  const { siteUrl, timeZone, posts } = input;
  const url = (path: string) => `${siteUrl}${path}`;
  const seen = new Set<string>();
  const entries: SitemapEntry[] = [];
  const add = (entry: SitemapEntry) => {
    if (seen.has(entry.url)) return;
    seen.add(entry.url);
    entries.push(entry);
  };

  // A live story's newest update is newer than the post's own modified time.
  const postDates = new Map(posts.map((post) => {
    const native = nativeStory(post.id);
    if (native) return [post.id, latest([new Date(native.modifiedAt), native.live ? new Date(native.live.updatedAt) : undefined])];
    const live = getPostLiveCoverage(post);
    const dates = [live?.startedAt, live?.endedAt, ...(live?.updates.map((update) => update.modified) ?? [])]
      .filter((date): date is string => Boolean(date)).map((date) => new Date(date));
    return [post.id, latest([modifiedAt(post, timeZone), ...dates])];
  }));
  const latestModified = latest([...postDates.values()]);
  const generalPosts = filterGeneralEditorialPosts(posts);

  add({ url: url("/"), lastModified: latestModified, changeFrequency: "daily", priority: 1 });

  // Sections: configured order first, then any other category that has stories.
  const orderedCategories = [
    ...input.sectionSlugs.flatMap((slug) => input.categories.filter((category) => category.slug === slug)),
    ...input.categories.filter((category) => !input.sectionSlugs.includes(category.slug))
  ];
  for (const category of orderedCategories) {
    if (category.slug === BEHIND_THE_SCENES.slug || category.slug === THE_PROWLER.slug) continue;
    if (category.slug === "sports" && !input.features.sports) continue;
    const categoryPosts = generalPosts.filter((post) => post.categories.includes(category.id));
    if (categoryPosts.length === 0) continue;
    add({
      url: url(getCategoryHref(category)),
      lastModified: latest(categoryPosts.map((post) => postDates.get(post.id))),
      changeFrequency: "daily",
      priority: 0.7
    });
  }

  const behindTheScenesPosts = getBehindTheScenesPosts(posts);
  if (behindTheScenesPosts.length > 0) {
    add({ url: url(BEHIND_THE_SCENES.path), lastModified: latest(behindTheScenesPosts.map((post) => postDates.get(post.id))), changeFrequency: "weekly", priority: 0.5 });
  }

  const prowlerPosts = getProwlerPosts(posts);
  if (prowlerPosts.length > 0) {
    add({ url: url(THE_PROWLER.path), lastModified: latest(prowlerPosts.map((post) => postDates.get(post.id))), changeFrequency: "weekly", priority: 0.5 });
  }

  for (const page of APPLICATION_PAGES) {
    add({ url: url(page.path), lastModified: latestModified, changeFrequency: page.changeFrequency, priority: page.priority });
  }

  if (input.coverages.length > 0) {
    add({ url: url("/coverage/"), lastModified: latestModified, changeFrequency: "weekly", priority: 0.6 });
  }

  // The video hub is listed once there is a video; with none it is noindex.
  const videoStories = getVideoStories(generalPosts);
  if (videoStories.length > 0) {
    add({ url: url("/watch/"), lastModified: latest(videoStories.map((post) => postDates.get(post.id))), changeFrequency: "daily", priority: 0.6 });
  }

  for (const page of input.pages) {
    if (page.slug === BEHIND_THE_SCENES.slug || page.slug === BEHIND_THE_SCENES.pageSlug || page.slug === THE_PROWLER.pageSlug) continue;
    if (getPageIndexing(page) !== "public") continue;
    add({ url: url(publicPageHref(page)), lastModified: modifiedAt(page, timeZone), changeFrequency: "monthly", priority: 0.5 });
  }

  for (const post of posts) {
    if (!getPostRouteParts(post)) continue;
    const images = getPostSitemapImages(post, siteUrl);
    add({ url: url(getPostHref(post)), lastModified: postDates.get(post.id), changeFrequency: "weekly", priority: 0.8, ...(images.length ? { images } : {}) });
  }

  for (const contributor of input.contributors) {
    if (!contributorIsIndexable(contributor, posts)) continue;
    const key = contributorKey(contributor);
    const contributorPosts = posts.filter((post) => getPostContributors(post).some((candidate) => contributorKey(candidate) === key));
    add({
      url: url(getContributorHref(contributor)),
      lastModified: latest(contributorPosts.map((post) => postDates.get(post.id))),
      changeFrequency: "weekly",
      priority: 0.6
    });
  }

  for (const coverage of input.coverages) {
    add({
      url: url(getCoverageHref(coverage)),
      lastModified: getWordPressInstant({ local: coverage.modified }, timeZone) ?? undefined,
      changeFrequency: "weekly",
      priority: 0.6
    });
  }

  return entries;
}
