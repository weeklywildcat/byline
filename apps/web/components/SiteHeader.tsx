import { StoryNavigation } from "@byline/ui";
import { getNavigation, getPublicationConfig } from "@/lib/publication";
import { THE_PROWLER } from "@/lib/the-prowler";

const publication = getPublicationConfig();
const headerNavigation = getNavigation("header");
// The menu's secondary links come from the same configuration: the footer's "About" group, never a second hard-coded list.
const secondaryNavigation = getNavigation("footer").filter((item) => item.group === "About");
// The compact menu keeps the About links short: Diversity & Inclusion stays in the footer only.
const menuSecondaryNavigation = secondaryNavigation.filter((item) => item.url !== "/diversity-inclusion/");
const DONATE_URL = "/donate/";

type SiteHeaderProps = {
  // "standard" is the publication header. "story-overlay" is the Minimal site navigation
  // a visually led story asks for: menu, logo and search over the story opening, and none
  // of the utility strip, masthead or section row. The layout chooses it before render.
  mode?: "standard" | "story-overlay";
  // Where the minimal bar's logo sits on a wide screen; the layout chooses it from the story's opening.
  logoAlign?: "center" | "start";
  // Pins the header bar while the page scrolls (homepage and stories).
  sticky?: boolean;
  // Puts the logo in the middle of a wide bar (stories), links on its left.
  centered?: boolean;
  // The homepage has no headline of its own, so its masthead is the page's h1.
  // The Prowler's section page uses the same rule for its own wordmark.
  homepage?: boolean;
  // "prowler" swaps in The Prowler wordmark on the satire section and its
  // stories; the utility strip then links back to the publication's homepage.
  masthead?: "publication" | "prowler";
  // The section this page belongs to: its own address, or the section a story was filed in.
  section?: string;
};

export function SiteHeader({ mode = "standard", logoAlign = "center", sticky = false, centered = false, homepage = false, masthead = "publication", section: currentSection }: SiteHeaderProps) {
  const prowler = masthead === "prowler";
  const brand = prowler
    ? { name: THE_PROWLER.name, href: THE_PROWLER.path, logoUrl: THE_PROWLER.logo.src, alt: THE_PROWLER.name }
    : { name: publication.identity.name, href: "/", logoUrl: publication.branding.masthead.url, alt: publication.branding.masthead.alt };
  if (mode === "story-overlay") {
    return (
      <StoryNavigation
        logoAlign={logoAlign}
        publicationName={brand.name}
        homeHref={brand.href}
        logoUrl={brand.logoUrl}
        sections={headerNavigation.map(({ label, url }) => ({ label, url }))}
        current={currentSection}
        secondary={menuSecondaryNavigation.map(({ label, url }) => ({ label, url }))}
      />
    );
  }
  const mastheadImage = <img src={brand.logoUrl} alt={brand.alt} />;
  const headerClass = [
    "site-header site-header--bar",
    sticky ? "site-header--pinned" : "",
    centered ? "site-header--centered" : "",
    prowler ? "site-header--prowler" : ""
  ].filter(Boolean).join(" ");

  const utility = (
    <div className="site-utility" aria-label="Publication details">
      {prowler
        ? <a className="site-utility-home" href="/">{publication.identity.name}</a>
        : null}
      <div className="header-tools" aria-label="Site tools">
        <a className="header-donate" href={DONATE_URL}>
          Donate
        </a>
        <a className="search-button" href="/search/" aria-label="Search" title="Search (press /)">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
        </a>
      </div>
    </div>
  );

  return (
    <header className={headerClass}>
      {homepage ? (
        <h1 className="masthead-logo">
          <a href={brand.href}>{mastheadImage}</a>
        </h1>
      ) : (
        <a className="masthead-logo" href={brand.href} aria-label={prowler ? THE_PROWLER.name : `${publication.identity.name} home`}>
          {mastheadImage}
        </a>
      )}

      <nav aria-label="Sections" className="section-nav">
        {headerNavigation.map((section) => (
          <a
            key={`${section.label}-${section.url}`}
            href={section.url}
            aria-current={section.url === currentSection ? (centered ? "true" : "page") : undefined}
            // The bar has room for one word: "Arts & Culture" shows as "Arts" and is still read in full.
            aria-label={section.label.includes(" & ") ? section.label : undefined}
          >
            {section.label.split(" & ")[0]}
          </a>
        ))}
      </nav>
      {utility}
    </header>
  );
}
