import { StoryTeaser } from "@/components/StoryTeaser";
import type { ArchivePost } from "@/lib/public-content";

type StoryPackageProps = {
  /** Newest first. */
  posts: ArchivePost[];
  // Off on a section's own page, where every story shares the section label.
  showCategory?: boolean;
  // Off on a writer's own page.
  showContributors?: boolean;
  /** Load the first photograph right away: for a package that opens its page. */
  priority?: boolean;
  /** Off where the stories are a suggestion under something else. */
  leads?: boolean;
};

const LEAD_SIZES = "(min-width: 1180px) 680px, (min-width: 901px) 60vw, 100vw";
const WIDE_SIZES = "(min-width: 1180px) 555px, (min-width: 641px) 48vw, 116px";
const CARD_SIZES = "(min-width: 1180px) 360px, (min-width: 901px) 31vw, (min-width: 641px) 48vw, 116px";

/**
 * How many cards run two to a row before the rest run three to a row, so that
 * every row is full: 5 cards are 2 + 3, 7 are 2 + 2 + 3, 9 are 3 + 3 + 3.
 */
export function wideCardCount(cards: number): number {
  if (cards % 3 === 0) return 0;
  return cards % 3 === 2 ? 2 : Math.min(cards, 4);
}

/** A list of stories: the newest beside its photograph, then full rows of cards. */
export function StoryPackage({ posts, showCategory = true, showContributors = true, priority = false, leads = true }: StoryPackageProps) {
  // Two stories share a row; a lead would leave the second one alone beneath it.
  const lead = !leads || posts.length === 2 ? null : posts[0] ?? null;
  const cards = lead ? posts.slice(1) : posts;
  const wide = wideCardCount(cards.length);

  return (
    <div className="story-package">
      {lead ? (
        <StoryTeaser post={lead} variant="lead" showCategory={showCategory} showContributors={showContributors} imageSizes={LEAD_SIZES} priority={priority} />
      ) : null}
      {cards.length > 0 ? (
        <div className={`story-rows story-rows-wide-${wide}`}>
          {cards.map((post, index) => (
            <StoryTeaser
              key={post.id}
              post={post}
              variant="standard"
              showCategory={showCategory}
              showContributors={showContributors}
              imageSizes={index < wide ? WIDE_SIZES : CARD_SIZES}
              priority={priority && !lead && index === 0}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
