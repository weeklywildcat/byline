import type { Metadata } from "@/lib/metadata";
import { SearchPageClient, type SearchIndexItem } from "@/components/SearchPageClient";
import { getBuildSnapshot } from "@/lib/build-snapshot";
import { filterVisibleContentPosts, getPrimaryVisibleCategory, getPublicTopicTags } from "@/lib/content";
import { formatDisplayDate, stripHtml } from "@/lib/format";
import { buildPageMetadata } from "@/lib/seo";
import { getPublicationConfig } from "@/lib/publication";
import { articleBodyPlainText } from "@byline/content/story";
import { getResponsiveImageProps } from "@/lib/media";
import { nativeStory } from "@/lib/native-snapshot";
import { ARCHIVE_SECTION, toSearchFacetValue, tokenise, type SearchPerson } from "@/lib/search";
import { getContributorHref, getContributorPhoto, getContributorRole, getFeaturedMedia, getPostContributors, getPostHref, isGuestContributor, type ArchiveContributor, type ArchivePost } from "@/lib/public-content";
import { getStoryVideoBadge, getVideoStoryMetadata } from "@/lib/story-video";

const publication = getPublicationConfig();

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: "Search",
    description: `Search ${publication.identity.shortName} stories by headline, author, section, or topic.`,
    path: "/search/",
    noIndex: true
  })
};

function getSearchExcerpt(value: string) {
  const text = stripHtml(value).replace(/\s*\[\s*(?:&hellip;|…|\.\.\.)\s*\]\s*$/i, "");

  if (text.length <= 180) {
    return text;
  }

  const trimmed = text.slice(0, 180);
  const lastSpace = trimmed.lastIndexOf(" ");

  return `${trimmed.slice(0, lastSpace > 0 ? lastSpace : trimmed.length).trim()}...`;
}

/** Wide enough for a sharp result photo on a high-density screen; the index names one file, not a set. */
const RESULT_IMAGE_WIDTH = 520;

function getSearchImage(post: ArchivePost): SearchIndexItem["image"] {
  const image = getResponsiveImageProps(getFeaturedMedia(post), { shape: "standard", imageSearchVisibility: "presentation" });
  if (!image) {
    const thumbnail = getVideoStoryMetadata(post)?.thumbnailUrl;
    return thumbnail ? { src: thumbnail } : undefined;
  }
  const files = (image.srcSet ?? "").split(", ").map((entry) => entry.split(" ")).filter(([src, width]) => src && width);
  const file = files.find(([, width]) => parseInt(width, 10) >= RESULT_IMAGE_WIDTH);
  return { src: file?.[0] ?? image.src, ...(image.objectPosition ? { position: image.objectPosition } : {}) };
}

/** Every word of the story once, minus the ones its result already shows. */
function getStoryWords(post: ArchivePost, shown: string) {
  const native = nativeStory(post.id);
  const text = native ? articleBodyPlainText(native.body) : stripHtml(post.content.rendered);
  const skip = new Set(tokenise(shown));
  return [...new Set(tokenise(text))].filter((word) => word.length > 1 && !skip.has(word)).join(" ");
}

function getSearchPeople(contributors: ArchiveContributor[], posts: ArchivePost[]): SearchPerson[] {
  const key = (person: ArchiveContributor) => `${isGuestContributor(person) ? "guest" : "user"}:${person.id}`;
  const counts = new Map<string, number>();
  for (const post of posts) for (const person of getPostContributors(post)) counts.set(key(person), (counts.get(key(person)) ?? 0) + 1);

  return contributors
    .map((person) => ({ person, storyCount: counts.get(key(person)) ?? 0 }))
    // Someone left out of the staff directory is found here only through their stories.
    .filter(({ person, storyCount }) => storyCount > 0 || (!isGuestContributor(person) && (person.bylineProfile ?? person.weeklyWildcatProfile)?.showInDirectory === true))
    .sort((left, right) => right.storyCount - left.storyCount || left.person.name.localeCompare(right.person.name))
    .map(({ person, storyCount }) => {
      const photo = getContributorPhoto(person);
      return { name: person.name, role: getContributorRole(person), href: getContributorHref(person), storyCount, ...(photo ? { image: photo.url } : {}) };
    });
}

export async function getSearchPageProps() {
  const snapshot = await getBuildSnapshot();
  const { posts, pages } = snapshot;
  const visiblePosts = filterVisibleContentPosts(posts);
  const storyItems: SearchIndexItem[] = visiblePosts.map((post) => {
    const title = stripHtml(post.title.rendered);
    const excerpt = getSearchExcerpt(post.excerpt.rendered || post.content.rendered);
    const category = getPrimaryVisibleCategory(post);
    const contributors = getPostContributors(post);
    const topicEntries = getPublicTopicTags(post).map((tag) => ({
      value: tag.slug,
      label: stripHtml(tag.name)
    }));
    const authorName = contributors.length > 0
      ? contributors.map((contributor) => contributor.name).join(", ")
      : `${publication.identity.shortName} Staff`;
    const sectionLabel = category ? stripHtml(category.name) : "";
    const video = getStoryVideoBadge(post);
    const image = getSearchImage(post);

    return {
      id: post.id,
      kind: "story",
      title,
      excerpt,
      href: getPostHref(post),
      category: sectionLabel,
      section: category?.slug ?? "",
      sectionLabel,
      author: authorName,
      authorKey: contributors.length > 0 ? contributors.map((contributor) => contributor.slug).join(",") : toSearchFacetValue(authorName),
      authorOptions: contributors.map((contributor) => ({ value: contributor.slug, label: contributor.name })),
      topics: topicEntries.map((topic) => topic.value),
      topicLabels: Object.fromEntries(topicEntries.map((topic) => [topic.value, topic.label])),
      date: formatDisplayDate(post.date),
      sortDate: post.date,
      words: getStoryWords(post, `${title} ${excerpt} ${authorName}`),
      ...(image ? { image } : {}),
      ...(video ? { video, searchTokens: ["video"] } : {})
    };
  });
  const archiveItems: SearchIndexItem[] = pages.filter((page) => page.bylinePage?.sportsArchive).map((page) => ({
    id: `archive-${page.id}`,
    kind: "archive",
    title: stripHtml(page.title.rendered),
    excerpt: getSearchExcerpt(page.excerpt.rendered || page.content.rendered),
    href: `/${page.slug}/`, category: "Sports Archive", section: ARCHIVE_SECTION, sectionLabel: "Archives",
    author: "", authorKey: "", date: "", sortDate: page.modified,
    searchTokens: [...new Set(stripHtml(page.content.rendered).split(/\s+/).filter(Boolean))]
  }));
  const items = [...storyItems, ...archiveItems];

  return {
    items,
    people: getSearchPeople(snapshot.contributors, visiblePosts),
    publicationName: publication.identity.shortName,
    searchGapEndpoint: process.env.NEXT_PUBLIC_SEARCH_GAP_ENDPOINT
  };
}

export default async function SearchPage() {
  const { publicationName, searchGapEndpoint } = await getSearchPageProps();
  return (
    <main className="search-page-shell">
      <SearchPageClient publicationName={publicationName} searchGapEndpoint={searchGapEndpoint} />
    </main>
  );
}
