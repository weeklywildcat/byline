import { SearchGlyph } from "@/components/SearchGlyph";
import { StoryPackage } from "@/components/StoryPackage";
import { filterGeneralEditorialPosts } from "@/lib/content";
import { getPublicationConfig } from "@/lib/publication";
import { getAllPosts } from "@/lib/public-content";

export default async function NotFound() {
  const { identity, urls } = getPublicationConfig();
  const posts = filterGeneralEditorialPosts(await getAllPosts()).slice(0, 3);

  return (
    <main className="not-found">
      <h1>Page not found</h1>
      <p>The link may have a typo, or the page may have moved. Try searching for it, or head to the <a href="/">homepage</a>.</p>

      {/* A plain form, so it works before, or without, any script. */}
      <form className="search-control" role="search" action="/search/">
        <label className="search-visually-hidden" htmlFor="not-found-query">Search {identity.shortName} stories</label>
        <input id="not-found-query" name="q" type="search" autoComplete="off" enterKeyHint="search" placeholder={`Search ${identity.shortName}`} required />
        <button type="submit" aria-label="Search"><SearchGlyph size={32} /></button>
      </form>

      {posts.length > 0 ? (
        <section aria-labelledby="not-found-stories">
          <h2 id="not-found-stories" className="search-results-heading">Latest stories</h2>
          <StoryPackage posts={posts} leads={false} />
        </section>
      ) : null}

      <p className="not-found-report">Did a link on our site bring you here? <a href={urls.contact}>Let us know</a> and we’ll fix it.</p>
    </main>
  );
}
