import type { ArticlePresentation } from "@byline/content/story";
import { filterGeneralEditorialPosts, getPublicTopicTags } from "@/lib/content";
import type { ArchivePost, ArchiveTag } from "@/lib/public-content";

/** A newsroom Topic with a public page, and the stories listed on it, newest first. */
export type TagArchive = { tag: ArchiveTag; posts: ArchivePost[] };

export function getTagHref(tag: Pick<ArchiveTag, "slug">) {
  return `/tag/${tag.slug}/`;
}

const archives = new WeakMap<ArchivePost[], TagArchive[]>();

/**
 * Every topic that has a page. Tag pages follow section pages: editorial flags
 * are not topics, and satire and Off Deadline stories stay out of news lists,
 * so a topic used only by those has no page. The route, the sitemap, the build
 * manifest and article links all read this, so a link never points nowhere.
 */
export function getTagArchives(posts: ArchivePost[]): TagArchive[] {
  const cached = archives.get(posts);
  if (cached) return cached;

  const byId = new Map<number, TagArchive>();
  const newestFirst = filterGeneralEditorialPosts(posts)
    .sort((left, right) => right.date.localeCompare(left.date) || right.id - left.id);
  for (const post of newestFirst) {
    for (const tag of getPublicTopicTags(post)) {
      const entry = byId.get(tag.id);
      if (!entry) byId.set(tag.id, { tag, posts: [post] });
      else if (!entry.posts.includes(post)) entry.posts.push(post);
    }
  }
  const result = [...byId.values()].sort((left, right) => left.tag.id - right.tag.id);
  archives.set(posts, result);
  return result;
}

/** Turns an article's topics into links where the topic has a page. */
export function linkTopics(presentation: ArticlePresentation, posts: ArchivePost[]): ArticlePresentation {
  // `post_tag-` is the legacy adapter's topic key and `topic-` the Payload snapshot's.
  const hrefs = new Map(getTagArchives(posts).flatMap(({ tag }) => [`post_tag-${tag.id}`, `topic-${tag.id}`].map((id) => [id, getTagHref(tag)] as const)));
  return {
    ...presentation,
    topics: presentation.topics.map((topic) => {
      const href = hrefs.get(topic.id);
      return href ? { ...topic, href } : topic;
    })
  };
}
