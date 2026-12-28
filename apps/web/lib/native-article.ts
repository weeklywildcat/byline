import { mediaCredit } from "@byline/article-body";
import { buildArticlePresentation, storyCardView, type PublicTerm, type StoryImageUsage } from "@byline/content/story";
import type { PublicStorySnapshot } from "@byline/content";
import { largestNaturalImage } from "@byline/content";
import type { ArticleRenderHost } from "@byline/ui/article-body";
import { cardThumbnailFiles } from "./card-thumbnails";
import { decodeHtml } from "./format";
import { attachLiveSource } from "./live-coverage";
import { getNativeSnapshot, nativeMedia, nativeStory, nativeStoryIndex } from "./native-snapshot";

function displayTerm(term: PublicTerm): PublicTerm {
  return { ...term, name: decodeHtml(term.name) };
}

// Imported taxonomy names can still contain WordPress HTML entities.
function storyWithDisplayTerms(story: PublicStorySnapshot): PublicStorySnapshot {
  return { ...story, section: displayTerm(story.section), sections: story.sections.map(displayTerm), topics: story.topics.map(displayTerm) };
}

/** `thumbnail` asks for the noindexed copies (lib/card-thumbnails.ts). */
export function nativeImage(id: number, usage: StoryImageUsage, thumbnail = false) {
  const asset = nativeMedia(id);
  if (asset?.manifest.kind !== "image") return null;
  const { manifest } = asset;
  const crop = usage.shape && usage.shape !== "social" ? manifest.crops[usage.shape] : undefined;
  // An art-directed alternative exists only where the editor made the crop.
  if (usage.cropOnly && !crop) return null;
  const prepared = usage.shape === "social" ? [manifest.social] : crop?.renditions ?? manifest.natural;
  const ladder = thumbnail ? cardThumbnailFiles(prepared) : prepared;
  const fallback = ladder[ladder.length - 1];
  const { x, y } = manifest.focalPoint;
  return {
    src: fallback.publicPath, alt: asset.alt, width: fallback.width, height: fallback.height, sizes: usage.sizes,
    srcSet: ladder.map((file) => `${file.publicPath} ${file.width}w`).join(", "),
    credit: mediaCredit(asset),
    ...(!crop && (x !== 50 || y !== 50) ? { objectPosition: `${x}% ${y}%` } : {})
  };
}

export function nativeArticleDate(iso: string) {
  const { locale, timezone } = getNativeSnapshot()!.publication;
  return new Intl.DateTimeFormat(locale, { dateStyle: "long", timeZone: timezone }).format(new Date(iso));
}

/**
 * Prepared files for a body image. A story block that fills a frame (a photo
 * Chapter, a Spotlight) may ask for a crop `shape`: it gets the editor's
 * explicit crop for that shape, or nothing, in which case the natural files
 * at the focal point serve (automatic crops are never generated).
 */
export const nativeBodyImage: ArticleRenderHost["imageSources"] = (asset, _sizes, shape) => {
  const item = nativeMedia(Number(asset.id));
  if (item?.manifest.kind !== "image") return undefined;
  const manifest = item.manifest;
  if (shape) {
    const renditions = manifest.crops[shape]?.renditions;
    if (!renditions?.length) return undefined;
    return { src: renditions[renditions.length - 1]!.publicPath, srcSet: renditions.map((file) => `${file.publicPath} ${file.width}w`).join(", ") };
  }
  return { src: largestNaturalImage(manifest).publicPath, srcSet: manifest.natural.map((file) => `${file.publicPath} ${file.width}w`).join(", ") };
};

export function nativeArticlePresentation(story: PublicStorySnapshot) {
  const { publication } = getNativeSnapshot()!;
  const { byTerm, byContributor, collections } = nativeStoryIndex()!;
  const presentation = buildArticlePresentation(storyWithDisplayTerms(story), {
    image: (id, usage) => {
      // In an article, a "card" is always another story's photo.
      const image = nativeImage(id, usage, usage.role === "card");
      return image && usage.role === "lead" ? { ...image, fallbackCaption: story.leadCaption } : image;
    },
    formatDate: nativeArticleDate,
    publication: { shortName: publication.identity.shortName, contactHref: publication.urls.contact },
    relatedCandidates: [...new Set([...story.sectionKeys, ...story.topicKeys].flatMap((key) => byTerm.get(key) ?? []))].map(storyWithDisplayTerms),
    contributorStories: [...new Set(story.contributorKeys.flatMap((key) => byContributor.get(key) ?? []))].map(storyWithDisplayTerms),
    series: (collections.get(story.id) ?? []).map((entry) => ({
      id: entry.id, title: entry.title, href: `/coverage/${entry.slug}/`, description: entry.description, format: entry.format,
      complete: entry.status === "past" || entry.status === "archived", stories: entry.stories.map((id) => nativeStory(id)!)
    }))
  });
  const live = attachLiveSource(presentation.live, story.id, {
    cms: publication.urls.cms,
    locale: publication.locale,
    timeZone: publication.timezone
  });
  return live === presentation.live ? presentation : { ...presentation, live };
}

export function nativeArticleCard(story: PublicStorySnapshot, usage: Pick<StoryImageUsage, "shape" | "sizes">) {
  return storyCardView(storyWithDisplayTerms(story), { image: (id) => nativeImage(id, { ...usage, role: "card", priority: false, searchVisibility: "presentation" }), formatDate: nativeArticleDate });
}
