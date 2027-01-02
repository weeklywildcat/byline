"use client";

import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { StoryVideoBadge, unbrokenScores } from "@byline/ui";
import { SearchGlyph } from "@/components/SearchGlyph";
import { reportZeroResultSearch } from "@/lib/search-gap";
import { THE_PROWLER } from "@/lib/the-prowler";
import {
  buildSearchFacets,
  ARCHIVE_SECTION,
  countSections,
  DEFAULT_SEARCH_STATE,
  getItemKind,
  getResultLabel,
  getSearchTerms,
  getSearchUrl,
  highlightText,
  parseSearchUrlState,
  searchIndex,
  searchPeople,
  termsOnlyInStory,
  type SearchFacetOption,
  type SearchIndexItem,
  type SearchPerson,
  type SearchUrlState
} from "@/lib/search";
import { parseSearchIndexDocument, SEARCH_INDEX_URL } from "@/lib/search-index";

export type { SearchIndexItem } from "@/lib/search";
export {
  scoreSearchResult,
  scoreSearchResult as scoreResult,
  searchIndex,
  highlightText,
  parseSearchUrlState,
  serializeSearchUrlState
} from "@/lib/search";

type SearchPageClientProps = {
  publicationName: string;
  searchGapEndpoint?: string;
  searchIndexUrl?: string;
};

/** Results shown at first, and added with each "Show more". */
const PAGE_SIZE = 12;
/** Stories offered before anything is typed, and when nothing is found. */
const SUGGESTION_COUNT = 6;

function syncSearchUrl(state: SearchUrlState, mode: "push" | "replace") {
  const nextUrl = getSearchUrl(window.location.href, state);
  const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;

  if (nextUrl === currentUrl) {
    return;
  }

  window.history[mode === "push" ? "pushState" : "replaceState"]({}, "", nextUrl);
}

function HighlightedText({ value, terms }: { value: string; terms: string[] }) {
  return (
    <>
      {highlightText(value, terms).map((part, index) =>
        part.matched ? (
          <mark key={`${part.text}-${index}`}>{part.text}</mark>
        ) : (
          <Fragment key={`${part.text}-${index}`}>{unbrokenScores(part.text)}</Fragment>
        )
      )}
    </>
  );
}

function FacetSelect({ id, label, value, options, emptyLabel, onChange }: {
  id: string;
  label: string;
  value: string;
  options: SearchFacetOption[];
  emptyLabel: string;
  onChange: (value: string) => void;
}) {
  if (options.length < 2 && !value) return null;
  return (
    <div className="search-select">
      <label className="search-visually-hidden" htmlFor={id}>{label}</label>
      <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">{emptyLabel}</option>
        {options.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
      </select>
    </div>
  );
}

function SearchResult({ item, terms }: { item: SearchIndexItem; terms: string[] }) {
  const kind = getItemKind(item);
  const inStory = termsOnlyInStory(item, terms);
  return (
    <article className="search-result">
      <div className="search-result-body">
        <p className="search-result-meta">
          {item.video ? <StoryVideoBadge /> : null}
          <span className="search-result-section">{kind === "story" ? item.category : getResultLabel(kind)}</span>
          {item.section === THE_PROWLER.slug ? <span className="search-result-satire">Satire</span> : null}
          {item.date ? <time dateTime={item.sortDate}>{item.date}</time> : null}
        </p>
        <h3><a href={item.href}><HighlightedText value={item.title} terms={terms} /></a></h3>
        {item.excerpt ? <p className="search-result-excerpt"><HighlightedText value={item.excerpt} terms={terms} /></p> : null}
        {item.author ? <p className="search-result-byline">By <HighlightedText value={item.author} terms={terms} /></p> : null}
        {inStory.length > 0 ? (
          <p className="search-result-mention">Mentioned in the story: {inStory.map((term, index) => <Fragment key={term}>{index > 0 ? ", " : null}<mark>{term}</mark></Fragment>)}</p>
        ) : null}
      </div>
      {item.image ? (
        <img className="search-result-image" src={item.image.src} alt="" width={260} height={173} loading="lazy" decoding="async" style={item.image.position ? { objectPosition: item.image.position } : undefined} />
      ) : null}
    </article>
  );
}

function SearchPeople({ people }: { people: SearchPerson[] }) {
  if (people.length === 0) return null;
  return (
    <section className="search-people" aria-label="People">
      {people.map((person) => (
        <a key={person.href} href={person.href}>
          {person.image
            ? <img src={person.image} alt="" width={64} height={64} decoding="async" />
            : <span className="search-person-initial" aria-hidden="true">{person.name.slice(0, 1)}</span>}
          <span>
            <strong>{person.name}</strong>
            <span>{[person.role, person.storyCount > 0 ? `${person.storyCount} ${person.storyCount === 1 ? "story" : "stories"}` : ""].filter(Boolean).join(" · ")}</span>
          </span>
        </a>
      ))}
    </section>
  );
}

export function SearchPageClient({ publicationName, searchGapEndpoint, searchIndexUrl = SEARCH_INDEX_URL }: SearchPageClientProps) {
  const [items, setItems] = useState<SearchIndexItem[] | null>(null);
  const [people, setPeople] = useState<SearchPerson[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loadError, setLoadError] = useState("");
  const [searchState, setSearchState] = useState<SearchUrlState>(DEFAULT_SEARCH_STATE);
  const inputRef = useRef<HTMLInputElement>(null);
  const hydratedRef = useRef(false);
  const facets = useMemo(() => items ? buildSearchFacets(items) : { sections: [], authors: [], topics: [] }, [items]);
  const terms = useMemo(() => getSearchTerms(searchState.query), [searchState.query]);
  const results = useMemo(() => items ? searchIndex(items, searchState) : [], [items, searchState]);
  // Counted before the section is chosen, so each button says what choosing it would show.
  const unsectioned = useMemo(() => items ? searchIndex(items, { ...searchState, section: "", type: "all" }) : [], [items, searchState]);
  const sectionCounts = useMemo(() => countSections(unsectioned), [unsectioned]);
  const archiveCount = useMemo(() => unsectioned.filter((item) => getItemKind(item) === "archive").length, [unsectioned]);
  const hasQuery = terms.length > 0;
  const isLoading = items === null && !loadError;
  const isArchive = searchState.type === "archive";
  const hasFilter = isArchive || Boolean(searchState.section || searchState.author || searchState.topic);
  const matchedPeople = useMemo(() => hasFilter ? [] : searchPeople(people, searchState.query), [hasFilter, people, searchState.query]);

  useEffect(() => {
    let cancelled = false;

    setItems(null);
    setLoadError("");
    void fetch(searchIndexUrl, { headers: { Accept: "application/json" } })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Search index request failed with ${response.status}.`);
        }

        return parseSearchIndexDocument(await response.json());
      })
      .then((document) => {
        if (!cancelled) {
          setItems(document.items);
          setPeople(document.people);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "The search index could not be loaded.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [searchIndexUrl, attempt]);

  useEffect(() => {
    const applyUrlState = () => {
      setSearchState(parseSearchUrlState(window.location.search, facets));
      setVisibleCount(PAGE_SIZE);
    };

    applyUrlState();
    hydratedRef.current = true;
    window.addEventListener("popstate", applyUrlState);

    return () => window.removeEventListener("popstate", applyUrlState);
  }, [facets]);

  useEffect(() => {
    if (!items || loadError || !hasQuery || results.length > 0 || matchedPeople.length > 0) {
      return;
    }

    // A short delay avoids reporting every intermediate keystroke while still
    // recording a zero-result query when the reader pauses on it.
    const timer = window.setTimeout(() => reportZeroResultSearch(searchState.query, { endpoint: searchGapEndpoint }), 350);

    return () => window.clearTimeout(timer);
  }, [hasQuery, items, loadError, results.length, matchedPeople.length, searchGapEndpoint, searchState.author, searchState.query, searchState.section, searchState.topic, searchState.type]);

  function updateSearchState(patch: Partial<SearchUrlState>, mode: "push" | "replace" = "replace") {
    const nextState = { ...searchState, ...patch };

    setSearchState(nextState);
    setVisibleCount(PAGE_SIZE);

    if (hydratedRef.current) {
      syncSearchUrl(nextState, mode);
    }
  }

  const clearFilters = () => updateSearchState({ type: "all", section: "", author: "", topic: "" }, "push");
  const isBrowsing = !hasQuery && !hasFilter;
  const shown = results.slice(0, isBrowsing ? SUGGESTION_COUNT : visibleCount);
  const sectionLabel = facets.sections.find((section) => section.value === searchState.section)?.label;
  const countLabel = `${results.length} ${results.length === 1 ? "result" : "results"}`;
  const heading = isBrowsing ? "Latest stories" : hasQuery ? countLabel : isArchive ? "Archives" : sectionLabel ?? "Stories";
  const status = isLoading ? "Loading search" : loadError ? "Search unavailable" : isBrowsing ? "" : countLabel;
  const latest = useMemo(() => (items ?? []).filter((item) => getItemKind(item) === "story" && item.section !== THE_PROWLER.slug).slice(0, SUGGESTION_COUNT), [items]);

  return (
    <section className="search-page" aria-labelledby="search-page-heading">
      <h1 id="search-page-heading" className="search-visually-hidden">Search {publicationName}</h1>

      <form
        className="search-control"
        role="search"
        action="/search/"
        onSubmit={(event) => {
          event.preventDefault();
          // Results are already on the page; this puts a phone's keyboard away so they can be seen.
          inputRef.current?.blur();
        }}
      >
        <label className="search-visually-hidden" htmlFor="search-query">Search {publicationName} stories</label>
        <input
          ref={inputRef}
          id="search-query"
          name="q"
          autoFocus
          autoComplete="off"
          enterKeyHint="search"
          type="search"
          value={searchState.query}
          onChange={(event) => updateSearchState({ query: event.target.value }, "replace")}
          onKeyDown={(event) => {
            if (event.key === "Escape" && searchState.query) {
              event.preventDefault();
              updateSearchState({ query: "" }, "replace");
            }
          }}
          placeholder={`Search ${publicationName}`}
          aria-controls="search-results"
        />
        {searchState.query ? (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              updateSearchState({ query: "" }, "replace");
              inputRef.current?.focus();
            }}
          >
            Clear
          </button>
        ) : <SearchGlyph size={32} />}
      </form>

      {items && (unsectioned.length > 0 || hasFilter) ? (
        <div className="search-filters">
          <div className="search-sections" role="group" aria-label="Section">
            <button type="button" aria-controls="search-results" aria-pressed={!searchState.section && !isArchive} onClick={() => updateSearchState({ type: "all", section: "" }, "push")}>All</button>
            {facets.sections.filter((section) => section.value !== ARCHIVE_SECTION).map((section) => {
              const count = sectionCounts.get(section.value) ?? 0;
              const pressed = !isArchive && searchState.section === section.value;
              // A section with nothing to show only takes up room, unless it is the one chosen.
              return count > 0 || pressed ? (
                <button type="button" aria-controls="search-results" key={section.value} aria-pressed={pressed} onClick={() => updateSearchState({ type: "all", section: section.value }, "push")}>
                  {section.label} <span>{count}</span>
                </button>
              ) : null;
            })}
            {archiveCount > 0 || isArchive ? (
              <button type="button" aria-controls="search-results" aria-pressed={isArchive} onClick={() => updateSearchState({ type: "archive", section: "" }, "push")}>
                Archives <span>{archiveCount}</span>
              </button>
            ) : null}
          </div>
          <div className="search-selects">
            <FacetSelect id="search-author-filter" label="Writer" value={searchState.author} options={facets.authors} emptyLabel="Any writer" onChange={(author) => updateSearchState({ author }, "push")} />
            <FacetSelect id="search-topic-filter" label="Topic" value={searchState.topic} options={facets.topics} emptyLabel="Any topic" onChange={(topic) => updateSearchState({ topic }, "push")} />
          </div>
        </div>
      ) : null}

      <p id="search-results-status" className="search-visually-hidden" role="status">{status}</p>

      <div id="search-results">
        {isLoading ? (
          <p className="search-note">Loading…</p>
        ) : loadError ? (
          <div className="search-nothing" role="alert">
            <h2>Search isn’t loading right now.</h2>
            <p>Check your connection and try again, or <a href="/stories/">browse all stories</a>.</p>
            <button type="button" className="search-action" onClick={() => setAttempt((value) => value + 1)}>Try again</button>
          </div>
        ) : (
          <>
            <SearchPeople people={matchedPeople} />
            {results.length > 0 ? (
              <>
                <h2 className="search-results-heading">{heading}</h2>
                <div className="search-result-list">
                  {shown.map((item) => <SearchResult key={item.id} item={item} terms={terms} />)}
                </div>
                {isBrowsing ? (
                  <a className="search-action" href="/stories/">See all stories</a>
                ) : results.length > shown.length ? (
                  <button type="button" className="search-action" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>
                    Show more <span className="search-visually-hidden">results, {results.length - shown.length} left</span>
                  </button>
                ) : null}
              </>
            ) : matchedPeople.length > 0 ? null : (
              <>
                <div className="search-nothing">
                  <h2>{hasQuery ? <>Nothing found for “{searchState.query.trim()}”.</> : "No stories match those filters."}</h2>
                  {hasFilter ? (
                    <>
                      {hasQuery ? <p>You’re only searching part of the site.</p> : null}
                      <button type="button" className="search-action" onClick={clearFilters}>{hasQuery ? "Search everything" : "Clear filters"}</button>
                    </>
                  ) : <p>Try fewer words, a last name, or a team.</p>}
                </div>
                {latest.length > 0 ? (
                  <>
                    <h2 className="search-results-heading">Latest stories</h2>
                    <div className="search-suggestion-list">
                      {latest.map((item) => <SearchResult key={item.id} item={item} terms={[]} />)}
                    </div>
                  </>
                ) : null}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
