import type { CSSProperties } from "react";
import { SocialIcon } from "@/components/SocialIcon";
import { getNavigation, getPublicationConfig } from "@/lib/publication";
import { BEHIND_THE_SCENES } from "@/lib/behind-the-scenes";

const publication = getPublicationConfig();
// A reader can change their analytics choice only where Byline asks for it.
const privacyControl = publication.analytics?.installTag === true && publication.analytics.consentMode === "ask";
const footerLinks = getNavigation("footer");
if (!footerLinks.some((link) => link.url === BEHIND_THE_SCENES.path)) {
  footerLinks.push({ label: BEHIND_THE_SCENES.name, url: BEHIND_THE_SCENES.path, locations: ["footer"], group: "About" });
}
const footerGroups = Object.entries(
  footerLinks.reduce<Record<string, ReturnType<typeof getNavigation>>>(
    (groups, item) => {
      const group = item.group || "More";
      groups[group] = [...(groups[group] ?? []), item];
      return groups;
    },
    {}
  )
).map(([title, links]) => ({ title, links }));
// Policies are small print: they share the closing line with the copyright
// notice rather than standing as a short column of their own.
const isSmallPrint = (title: string) => /^(policies|legal)$/i.test(title);
const linkGroups = footerGroups.filter((group) => !isSmallPrint(group.title));
const smallPrint = footerGroups.filter((group) => isSmallPrint(group.title));

export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="footer-brand">
          <a className="footer-logo" href="/" aria-label={`${publication.identity.name} home`}>
            <span
              aria-hidden="true"
              style={{ "--footer-logo-url": `url(${JSON.stringify(publication.branding.logo.url)})` } as CSSProperties}
            />
          </a>
          <p className="footer-tagline">{publication.identity.tagline}</p>
          <address>{publication.location.address}</address>
          <div className="footer-contact">
            <a href={publication.urls.contact}><SocialIcon service="contact" />Contact</a>
            {publication.social.map((account) => (
              <a key={account.url} href={account.url}><SocialIcon service={account.service} />{account.label}</a>
            ))}
          </div>
        </div>

        <div className="footer-link-groups">
          {linkGroups.map((group) => (
            <nav
              key={group.title}
              aria-label={`Footer ${group.title}`}
              className={`footer-link-group${group.links.length > 6 ? " footer-link-group-long" : ""}`}
            >
              <h2>{group.title}</h2>
              <div className="footer-links">
                {group.links.map((link) => (
                  <a key={`${link.label}-${link.url}`} href={link.url}>
                    {link.label}
                  </a>
                ))}
              </div>
            </nav>
          ))}
        </div>

        <div className="footer-small-print">
          <p>{publication.licensing.copyrightNotice}</p>
          {smallPrint.map((group) => (
            <nav key={group.title} aria-label={`Footer ${group.title}`}>
              {group.links.map((link) => (
                <a key={`${link.label}-${link.url}`} href={link.url}>{link.label}</a>
              ))}
            </nav>
          ))}
          {privacyControl ? <button type="button" className="footer-privacy-settings" data-analytics-privacy>Privacy settings</button> : null}
        </div>
      </div>
    </footer>
  );
}
