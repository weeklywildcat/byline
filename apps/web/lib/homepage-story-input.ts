import type { HomepageCoverageInput, HomepagePublicationInput, HomepageStoryInput } from "@byline/ui/homepage";
import type { BylinePublicationConfig } from "@byline/core";
import { isAthleteSpotlightPost, isSpecialCoveragePost } from "@/lib/content";
import { toAthleteSpotlightView, toStoryView } from "@/lib/story-view";
import { getPublicationConfig } from "@/lib/publication";
import { getFeaturedMedia, getPostCategories, type ArchiveCoverage, type ArchivePost } from "@/lib/public-content";

/**
 * The static site's adapter into the canonical homepage resolver.
 *
 * The build-time WordPress record is flattened here into the neutral story
 * input `@byline/ui/homepage` reads. Studio has its own adapter over the REST
 * shape; from this point on both hosts run the identical selection and
 * resolution code.
 */
export function toHomepageStoryInput(post: ArchivePost): HomepageStoryInput {
  return {
    id: post.id,
    sticky: post.sticky === true,
    nothingburger: (post.byline ?? post.weeklyWildcat)?.nothingburger === true,
    categorySlugs: getPostCategories(post).map((category) => category.slug),
    categoryIds: post.categories,
    tagIds: post.tags,
    authorId: post.author,
    hasFeaturedImage: Boolean(getFeaturedMedia(post)),
    isAthleteSpotlight: isAthleteSpotlightPost(post),
    isSpecialCoverage: isSpecialCoveragePost(post),
    view: toStoryView(post),
    cleanDeckView: toStoryView(post, { cleanDeck: true }),
    athleteSpotlightView: toAthleteSpotlightView(post)
  };
}

export function toHomepageStoryInputs(posts: readonly ArchivePost[]): HomepageStoryInput[] {
  return posts.map(toHomepageStoryInput);
}

/**
 * Adapts the public Coverage response to the resolver's relationship-only
 * contract. The resolver never receives titles, descriptions, artwork, or any
 * other Coverage presentation data.
 */
export function toHomepageCoverageInputs(coverages: readonly ArchiveCoverage[]): HomepageCoverageInput[] {
  return coverages.flatMap((coverage) => {
    const id = typeof coverage.id === "number" ? coverage.id : Number(coverage.id);
    if (!Number.isInteger(id) || id <= 0) return [];

    return [{
      id,
      storyIds: coverage.stories.map((story) => story.id),
      isPublic: true,
      exists: true
    }];
  });
}

export function toHomepagePublicationInput(
  publication: BylinePublicationConfig = getPublicationConfig(),
  calendarHeading?: string
): HomepagePublicationInput {
  return {
    shortName: publication.identity.shortName,
    // Defensive rather than strict: an installed site's stored publication
    // record, and several focused tests, carry only the fields their case
    // exercises. A missing optional field must not break homepage resolution.
    name: publication.identity.name ?? publication.identity.shortName,
    organizationName: publication.identity.organizationName ?? publication.identity.shortName,
    contactHref: publication.urls?.contact ?? "#contact",
    social: (publication.social ?? []).map((social) => ({
      label: social.label,
      url: social.url,
      service: social.service
    })),
    features: {
      events: publication.features.events === true,
      sports: publication.features.sports === true,
      newsletter: publication.features.newsletter === true
    },
    calendarHeading: calendarHeading ?? (publication.appearance?.theme === "weekly-wildcat"
      ? "At NSHS"
      : `At ${publication.identity.organizationName ?? publication.identity.shortName}`)
  };
}
