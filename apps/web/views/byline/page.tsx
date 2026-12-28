import type { Metadata } from "@/lib/metadata";
import { getPublicationConfig } from "@/lib/publication";
import { absoluteUrl, buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";

const publication = getPublicationConfig();

const REPOSITORY = "https://github.com/weeklywildcat/byline";

const CONTENTS = [
  { id: "how-it-works", label: "How it works" },
  { id: "where-it-stands", label: "Where it stands" },
  { id: "get-a-copy", label: "Get your own copy" },
  { id: "design", label: "Design your website" },
  { id: "before-launch", label: "Before you launch" }
] as const;

const title = "Use Byline in your newsroom";
const description = `Byline is the newsroom software behind ${publication.identity.shortName}. Here is how it works and how another newsroom can make its own copy and design its own website.`;

export const metadata: Metadata = {
  ...buildPageMetadata({ title, description, path: "/byline/" })
};

export default function BylinePage() {
  const name = publication.identity.shortName;
  const pageSchema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: title,
    description,
    url: absoluteUrl("/byline/")
  };
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name: title, path: "/byline/" }
  ]);

  return (
    <main className="about-page byline-page">
      <script id="byline-json-ld" type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(pageSchema) }} />
      <script
        id="byline-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />

      <header className="about-masthead">
        <div className="about-masthead-main">
          <p className="about-kicker">Byline</p>
          <h1>{title}</h1>
          <p className="about-lede">
            Byline is the software our students built to run {name}. Other newsrooms are welcome to use it. It isn&rsquo;t a
            ready-made product yet, so for now that means making your own copy and changing it to fit your paper.
          </p>
        </div>
        <nav className="about-contents" aria-label="On this page">
          <p>On this page</p>
          <ol>
            {CONTENTS.map((item) => (
              <li key={item.id}>
                <a href={`#${item.id}`}>{item.label}</a>
              </li>
            ))}
          </ol>
        </nav>
      </header>

      <section className="about-section" id="how-it-works" aria-labelledby="how-it-works-heading">
        <h2 id="how-it-works-heading">How it works</h2>
        <div className="about-section-body">
          <div className="about-columns">
            <div className="about-prose">
              <h3>Byline Newsroom</h3>
              <p>
                A private, signed-in workspace for your staff. This is where you pitch and plan stories, write and edit them,
                manage photos and publish.
              </p>
            </div>
            <div className="about-prose">
              <h3>Your public website</h3>
              <p>
                A separate site that is built from what you publish. It is made of static files, so there is no public server
                or database to look after, and drafts and staff accounts stay in the newsroom.
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="about-section" id="where-it-stands" aria-labelledby="where-it-stands-heading">
        <h2 id="where-it-stands-heading">Where it stands</h2>
        <div className="about-section-body">
          <div className="about-prose about-prose-wide">
            <p>
              We built Byline for one paper, ours, and we haven&rsquo;t made it general yet. There is no hosted version, no
              sign-up and no setup wizard. The newsroom is the part you can reuse most directly. The website still has a lot
              of {name} in it: the theme, the homepage and pages like About and Join.
            </p>
            <p>
              We are a student newsroom, so we can&rsquo;t promise support. If you try it, we would still like to hear how it
              goes. <a href={publication.urls.contact}>Get in touch</a>.
            </p>
          </div>
        </div>
      </section>

      <section className="about-section" id="get-a-copy" aria-labelledby="get-a-copy-heading">
        <h2 id="get-a-copy-heading">Get your own copy</h2>
        <div className="about-section-body">
          <div className="about-prose about-prose-wide">
            <p>
              Byline&rsquo;s code is open source under the <a href={`${REPOSITORY}/blob/main/LICENSE`}>MIT license</a>, so you
              can use it and change it. The license covers the code, not our name, logos, photos or writing. The{" "}
              <a href={`${REPOSITORY}/blob/main/NOTICE.md`}>notice</a> says what is left out.
            </p>
            <p>
              <a href={`${REPOSITORY}/fork`}>Fork Byline on GitHub</a>. A fork is your own copy that stays connected to ours,
              so you can bring in our fixes and new features later. The more you change, the more work that will be.
            </p>
            <p>
              Then follow the <a href={`${REPOSITORY}/blob/main/docs/getting-started.md`}>getting started guide</a> to run
              the newsroom and a practice version of the website on your own computer.
            </p>
            <p>
              To go live you need two things: a server that can run the newsroom with a PostgreSQL database and storage for
              your files, and a static host for the website. The{" "}
              <a href={`${REPOSITORY}/blob/main/docs/newsroom-deployment.md`}>deployment guide</a> explains how ours is set
              up.
            </p>
          </div>
        </div>
      </section>

      <section className="about-section" id="design" aria-labelledby="design-heading">
        <h2 id="design-heading">Design your website</h2>
        <div className="about-section-body">
          <div className="about-prose about-prose-wide">
            <p>
              Your website should look like your paper, not ours. You can design it with a web developer, or have an AI coding
              agent such as Claude Code or Codex do most of the work. The code includes written guides that agents can read
              before they change anything.
            </p>
            <p>You could start with something like this, filled in with your own details:</p>
            <blockquote>
              This is our fork of Byline. Read AGENTS.md and docs/getting-started.md first. Turn it into the newsroom and
              website for [paper name] at [school]. Replace everything that belongs to {name}, including its name, logos,
              colors, pages, contact details and analytics, with ours. Run the checks and show us the site before anything is
              deployed.
            </blockquote>
            <p>
              Someone on your team should still own the hosting accounts and passwords, and check the work before it goes
              live.
            </p>
          </div>
        </div>
      </section>

      <section className="about-section" id="before-launch" aria-labelledby="before-launch-heading">
        <h2 id="before-launch-heading">Before you launch</h2>
        <div className="about-section-body">
          <div className="about-prose about-prose-wide">
            <p>Make sure none of our paper is still in yours. Check for:</p>
            <ul>
              <li>Our name, logos, photos, stories and staff</li>
              <li>Our email addresses, web addresses and social accounts</li>
              <li>Our analytics code, so your readers aren&rsquo;t counted in our reports</li>
              <li>Our policies, including privacy and terms. Write your own</li>
            </ul>
            <p>
              <a href={REPOSITORY}>View Byline on GitHub</a>
            </p>
          </div>
        </div>
      </section>
    </main>
  );
}
