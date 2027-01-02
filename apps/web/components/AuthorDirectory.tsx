import { getNativeSnapshot, nativeStoryIndex } from "@/lib/native-snapshot";
import { nativeImage } from "@/lib/native-article";
import { ContributorDirectoryCard } from "@byline/ui/contributor-profile";
import { filterVisibleContentPosts } from "@/lib/content";
import {
  getAllPosts,
  getAllPublicContributors,
  getContributorHref,
  getContributorPhoto,
  getContributorRole,
  getPostContributors,
  isGuestContributor,
  type ArchiveContributor
} from "@/lib/public-content";

async function getAuthorCards() {
  const [contributors, posts] = await Promise.all([getAllPublicContributors(), getAllPosts()]);
  const visiblePosts = filterVisibleContentPosts(posts);
  const authorPosts = contributors.map((contributor) => ({
    contributor,
    posts: visiblePosts.filter((post) => getPostContributors(post).some((candidate) => {
      if (isGuestContributor(candidate) !== isGuestContributor(contributor)) return false;

      return isGuestContributor(candidate)
        ? candidate.id === contributor.id || candidate.slug === contributor.slug
        : candidate.id === contributor.id;
    }))
  }));

  return authorPosts.sort((a, b) => b.posts.length - a.posts.length || a.contributor.name.localeCompare(b.contributor.name));
}

function AuthorCard({ contributor, storyCount }: { contributor: ArchiveContributor; storyCount: number }) {
  const photo = getContributorPhoto(contributor);
  return <ContributorDirectoryCard person={{ name: contributor.name, role: getContributorRole(contributor), photo: photo ? { ...photo, url: photo.url } : null }} href={getContributorHref(contributor)} storyCount={storyCount} />;
}

type AuthorDirectoryProps = {
  className?: string;
};

/** Portraits, roles and names. The bio is on each person's own page. */
export async function AuthorDirectory({ className }: AuthorDirectoryProps) {
  const native = getNativeSnapshot();
  if (native) {
    const { byContributor } = nativeStoryIndex()!;
    const people = native.datasets.people.filter((person) => person.directoryVisible).map((person) => ({
      person, storyCount: byContributor.get(`person:${person.id}`)?.length ?? 0
    })).sort((a, b) => b.storyCount - a.storyCount || a.person.name.localeCompare(b.person.name));
    return (
      <div className={className ? `author-card-grid ${className}` : "author-card-grid"}>
        {people.map(({ person, storyCount }) => {
          const image = person.portrait ? nativeImage(person.portrait, { role: "contributor", shape: "square", sizes: "152px", priority: false, searchVisibility: "presentation" }) : null;
          const photo = image ? { ...image, url: image.src } : null;
          return <ContributorDirectoryCard key={person.id} person={{ name: person.name, role: person.newsroomRole, photo }}
            href={person.hasProfilePage ? `/author/${person.slug}/` : null} storyCount={storyCount} />;
        })}
      </div>
    );
  }
  const authorCards = await getAuthorCards();

  return (
    <div className={className ? `author-card-grid ${className}` : "author-card-grid"}>
      {authorCards.map(({ contributor, posts }) => (
        <AuthorCard key={`${isGuestContributor(contributor) ? "guest" : "user"}-${contributor.id}-${contributor.slug}`} contributor={contributor} storyCount={posts.length} />
      ))}
    </div>
  );
}
