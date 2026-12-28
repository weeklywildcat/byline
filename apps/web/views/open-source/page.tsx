import type { Metadata } from "@/lib/metadata";
import { getPublicationConfig } from "@/lib/publication";
import { absoluteUrl, buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";

const publication = getPublicationConfig();

type Project = {
  name: string;
  label: string;
  paragraphs: string[];
  links: { label: string; href: string }[];
};

const projects: Project[] = [
  {
    name: "Byline",
    label: "Newsroom platform · MIT",
    paragraphs: [
      `Byline is ${publication.identity.shortName}'s custom newsroom and publishing platform. Development began in June 2026 as part of a rebuild of our WordPress-based website and has since expanded to include most of our newsroom operations.`,
      "Our staff use Byline to organize coverage, manage assignments, write and edit stories, upload photos and publish articles. It also includes tools for live reporting, conducting polls, managing datasets and editing the website's front page.",
      "Byline is built using Payload CMS, Next.js and PostgreSQL, with a separate public website built using Astro. When our editors publish content, Byline generates and deploys an updated version of the website. Previously published content remains available even when our newsroom server is offline.",
      "Development takes place publicly on GitHub."
    ],
    links: [
      { label: "Use it in your newsroom", href: "/byline/" },
      { label: "Source code", href: "https://github.com/weeklywildcat/byline" },
      { label: "Documentation", href: "https://github.com/weeklywildcat/byline/tree/main/docs" }
    ]
  },
  {
    name: "Tilecast",
    label: "Digital signage · AGPL-3.0",
    paragraphs: [
      `Tilecast is an independent, open-source digital signage platform developed at ${publication.identity.organizationName}.`,
      "The project began as an effort to restore the digital displays around the school using existing computers. These displays are now used for school announcements, upcoming events and other content.",
      "Tilecast has since expanded into a general-purpose digital signage platform that can be installed and used by other schools, businesses and organizations.",
      "It includes tools for creating layouts, scheduling content and remotely managing displays. Tilecast is self-hosted and its core is licensed under the GNU AGPL-3.0."
    ],
    links: [
      { label: "Website and documentation", href: "https://tilecast.org/" },
      { label: "Source code", href: "https://github.com/gbyo/tilecast" }
    ]
  }
];

const title = `Open Source at ${publication.identity.shortName}`;
const description = `Learn about Byline, the newsroom and publishing platform behind ${publication.identity.shortName}, and Tilecast, the digital signage software used at ${publication.identity.organizationName}.`;

export const metadata: Metadata = {
  ...buildPageMetadata({
    title,
    description,
    path: "/open-source/"
  })
};

export default function OpenSourcePage() {
  const pageSchema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    description,
    url: absoluteUrl("/open-source/")
  };
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name: "Open Source", path: "/open-source/" }
  ]);

  return (
    <main className="static-page-shell open-source-page">
      <script
        id="open-source-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(pageSchema) }}
      />
      <script
        id="open-source-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />
      <article className="static-page">
        <header className="static-page-header">
          <p>Built by students</p>
          <h1>{title}</h1>
          <div className="static-page-deck">
            {publication.identity.shortName} develops and maintains its own software for newsroom operations and publishing.
            We also use software developed at {publication.identity.organizationName} to manage the school's digital displays.
          </div>
        </header>

        <div className="open-source-projects">
          {projects.map((project) => (
            <section className="open-source-project" key={project.name} aria-labelledby={`open-source-${project.name.toLowerCase()}`}>
              <p className="open-source-project-label">{project.label}</p>
              <h2 id={`open-source-${project.name.toLowerCase()}`}>{project.name}</h2>
              {project.paragraphs.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
              <div className="open-source-project-links">
                {project.links.map((link) => (
                  <a key={link.href} href={link.href}>
                    {link.label}
                  </a>
                ))}
              </div>
            </section>
          ))}
        </div>
      </article>
    </main>
  );
}
