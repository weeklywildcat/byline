import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SiteFooter } from "@/components/SiteFooter";
import { getNavigation, getPublicationConfig } from "@/lib/publication";

describe("site footer", () => {
  const html = renderToStaticMarkup(<SiteFooter />);

  it("keeps every configured footer link, the contact link and the social accounts", () => {
    const publication = getPublicationConfig();
    const urls = [...getNavigation("footer"), ...publication.social].map((link) => link.url).concat(publication.urls.contact);
    expect(urls.length).toBeGreaterThan(10);
    for (const url of urls) expect(html).toContain(`href="${url}"`);
  });

  it("puts the policies on the closing line instead of in a column", () => {
    const smallPrint = html.slice(html.indexOf("footer-small-print"));
    expect(smallPrint).toContain('aria-label="Footer Policies"');
    expect(smallPrint).toContain('href="/privacy/"');
    expect(html).not.toContain("<h2>Policies</h2>");
  });
});
