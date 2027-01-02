import { getPublicationNavigation, normalizePublicationConfig } from "@byline/core";
import { WEEKLY_WILDCAT_PUBLICATION } from "@byline/theme-weekly-wildcat/publication";

export { WEEKLY_WILDCAT_PUBLICATION };

function configuredPublication(): unknown {
  const serialized = process.env.BYLINE_PUBLICATION_JSON;
  if (!serialized) return WEEKLY_WILDCAT_PUBLICATION;

  try {
    return JSON.parse(serialized);
  } catch {
    return WEEKLY_WILDCAT_PUBLICATION;
  }
}

const publication = normalizePublicationConfig(configuredPublication(), WEEKLY_WILDCAT_PUBLICATION);
publication.appearance = { theme: "weekly-wildcat", tokenOverrides: {} };
// /sports/ only redirects to the fixed sports archive. Navigation saved before
// the archive retirement still points there, so send it to current coverage.
publication.navigation = publication.navigation.map((item) =>
  item.url === "/sports/" ? { ...item, url: "/category/sports/" } : item
);

export function getPublicationConfig() {
  return publication;
}

// Published and linked in the footer, but left out of the header until each has
// enough stories to promote. Delete a line to bring its section back.
const NOT_IN_HEADER = new Set([
  "/the-prowler/",
  "/category/opinion/"
]);

export function getNavigation(location: "header" | "footer") {
  const navigation = getPublicationNavigation(publication, location);
  if (location === "footer") return navigation;
  // A section the footer lists belongs in the header too, after the ones chosen for it.
  const chosen = new Set(navigation.map((item) => item.url));
  const sections = getPublicationNavigation(publication, "footer").filter((item) => item.url.startsWith("/category/") && !chosen.has(item.url));
  return [...navigation, ...sections].filter((item) => !NOT_IN_HEADER.has(item.url));
}
