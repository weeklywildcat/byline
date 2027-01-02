import type { Metadata } from "@/lib/metadata";
import { AuthorDirectory } from "@/components/AuthorDirectory";
import { SectionHeader } from "@/components/SectionHeader";
import { filterGeneralEditorialPosts, filterVisibleContentPosts } from "@/lib/content";
import { stripHtml } from "@/lib/format";
import { getPublicationConfig } from "@/lib/publication";
import { absoluteUrl, buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";
import { getAllPosts, getFeaturedMedia, getPostHref, type ArchiveMedia, type ArchivePost } from "@/lib/public-content";

type BrandFile = { href: string; format: string; size: string };

type BrandAsset = {
  title: string;
  description: string;
  /** The same artwork in each format it comes in; the first is the one shown. */
  files: BrandFile[];
  previewTone?: "light" | "dark";
};

const weeklyWildcatLogoAssets: BrandAsset[] = [
  {
    title: "Wide Logo, Black",
    description: "The main logo, for light backgrounds, headers and print.",
    files: [
      { href: "/media-kit/logos/SVG/Weekly Wildcat Wide Logo - SVG Black.svg", format: "SVG", size: "Vector" },
      { href: "/media-kit/logos/PNG/Weekly Wildcat Wide Logo - SVG Black.png", format: "PNG", size: "1263 x 147" }
    ]
  },
  {
    title: "Wide Logo, White",
    description: "The main logo, for dark backgrounds, video title cards and overlays.",
    files: [
      { href: "/media-kit/logos/SVG/Weekly Wildcat Wide Logo - SVG White.svg", format: "SVG", size: "Vector" },
      { href: "/media-kit/logos/PNG/Weekly Wildcat Wide Logo - PNG White.png", format: "PNG", size: "1263 x 147" }
    ],
    previewTone: "dark"
  },
  {
    title: "Standard Logo, Black",
    description: "The stacked logo, for light backgrounds and tighter spaces.",
    files: [
      { href: "/media-kit/logos/SVG/Weekly Wildcat Standard Logo - SVG Black.svg", format: "SVG", size: "Vector" },
      { href: "/media-kit/logos/PNG/Weekly Wildcat Standard Logo - Black PNG.png", format: "PNG", size: "1843 x 588" }
    ]
  },
  {
    title: "Standard Logo, White",
    description: "The stacked logo, for dark backgrounds, slides and overlays.",
    files: [
      { href: "/media-kit/logos/SVG/Weekly Wildcat Standard Logo - SVG White.svg", format: "SVG", size: "Vector" },
      { href: "/media-kit/logos/PNG/Weekly Wildcat Standard Logo - White PNG.png", format: "PNG", size: "1843 x 588" }
    ],
    previewTone: "dark"
  },
  {
    title: "Social Share Image",
    description: "Shown when a shared page or story has no image of its own.",
    files: [{ href: "/media-kit/open-graph-social.png", format: "PNG", size: "1200 x 600" }]
  }
];

const weeklyWildcatFontAssets = [
  {
    name: "Babbell Bold",
    role: "Logo lettering",
    sample: "logo"
  },
  {
    name: "Erode",
    role: "Headlines, section names and front page decks",
    sample: "Ninety Six Shuts Out Thornwell, 63-0",
    className: "media-kit-font-sample-headline"
  },
  {
    name: "Newsreader",
    role: "Story text and story page decks",
    sample: "Weekly Wildcat covers school stories with clarity and energy.",
    className: "media-kit-font-sample-serif"
  },
  {
    name: "Libre Franklin",
    role: "Navigation, section labels, bylines, metadata and buttons",
    sample: "News, Sports, Opinion, Features",
    className: "media-kit-font-sample-nav"
  }
];

// The Weekly Wildcat palette: maroon is the only accent, on white and ink.
const weeklyWildcatColors = [
  { name: "Wildcat Maroon", hex: "#73192a", role: "The accent: small labels, links, highlights" },
  { name: "Deep Maroon", hex: "#4a0f1a", role: "Hover and pressed states, maroon bands" },
  { name: "Ink", hex: "#121212", role: "Headlines, body text, heavy rules, dark bands" },
  { name: "White", hex: "#ffffff", role: "Page background" },
  { name: "Gray", hex: "#545454", role: "Decks, metadata and secondary text" },
  { name: "Rule", hex: "#e2e2e2", role: "Hairlines between stories" }
];

const publication = getPublicationConfig();
const isWeeklyWildcatTheme = publication.appearance.theme === "weekly-wildcat";

function configuredBrandAssets(): BrandAsset[] {
  if (isWeeklyWildcatTheme) return weeklyWildcatLogoAssets;

  const candidates = [
    ["Masthead", publication.branding.masthead, "Primary publication masthead."],
    ["Publication Logo", publication.branding.logo, "Primary publication logo."],
    ["Organization Logo", publication.branding.organizationLogo, "Organization or school mark."],
    ["Default Social Image", publication.branding.defaultSocialImage, "Default social sharing image."]
  ] as const;
  const seen = new Set<string>();
  return candidates.flatMap(([title, asset, description]) => {
    if (!asset.url || seen.has(asset.url)) return [];
    seen.add(asset.url);
    const extension = /\.([a-z0-9]+)(?:\?|$)/i.exec(asset.url)?.[1]?.toUpperCase() || "IMAGE";
    const size = asset.width && asset.height ? `${asset.width} x ${asset.height}` : extension === "SVG" ? "Vector" : "Original";
    return [{ title, description, files: [{ href: asset.url, format: extension, size }] }];
  });
}

const logoAssets = configuredBrandAssets();
const fontAssets = isWeeklyWildcatTheme ? weeklyWildcatFontAssets : [
  { name: "Theme display font", role: "Headlines and section titles", sample: publication.identity.shortName, className: "media-kit-font-sample-display" },
  { name: "Theme body font", role: "Stories and descriptive copy", sample: `${publication.identity.shortName} covers its community with clarity and care.`, className: "media-kit-font-sample-body" },
  { name: "Theme interface font", role: "Navigation, labels and metadata", sample: "NEWS  FEATURES  OPINION", className: "media-kit-font-sample-ui" }
];
const mediaKitDescription = `Download ${publication.identity.shortName} brand assets, publication images, and newsroom information for media use.`;

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: "Media Kit",
    description: mediaKitDescription,
    path: "/media-kit/"
  })
};

function getImageCredit(image: ArchiveMedia) {
  return stripHtml(
    (image.bylineImage ?? image.weeklyWildcatImage)?.creditText ||
      image.media_details?.image_meta?.credit ||
      image.media_details?.image_meta?.copyright ||
      ""
  );
}

function getImageAlt(image: ArchiveMedia) {
  return image.alt_text || stripHtml(image.title?.rendered ?? "") || `${publication.identity.shortName} editorial image`;
}

function getMediaKitImages(posts: ArchivePost[]) {
  const seenImages = new Set<number>();

  return posts
    .map((post) => ({
      post,
      image: getFeaturedMedia(post)
    }))
    .filter((item): item is { post: ArchivePost; image: ArchiveMedia } => {
      if (!item.image?.source_url || seenImages.has(item.image.id)) {
        return false;
      }

      seenImages.add(item.image.id);
      return true;
    })
    .slice(0, 6);
}

export default async function MediaKitPage() {
  const posts = filterVisibleContentPosts(await getAllPosts());
  const mediaImages = getMediaKitImages(filterGeneralEditorialPosts(posts));
  const pageSchema = {
    "@context": "https://schema.org",
    "@type": "WebPage",
    name: "Media Kit",
    description: mediaKitDescription,
    url: absoluteUrl("/media-kit/")
  };
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name: "Media Kit", path: "/media-kit/" }
  ]);

  return (
    <main className="section-page-shell media-kit-page">
      <script
        id="media-kit-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(pageSchema) }}
      />
      <script
        id="media-kit-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />

      <SectionHeader
        title="Media Kit"
        description={`Brand assets, publication images, b-roll notes, and newsroom information for ${publication.identity.shortName}.`}
        level={1}
      />

      <section className="media-kit-intro" aria-labelledby="media-kit-intro-heading">
        <h2 id="media-kit-intro-heading">Use the official marks and credit student work clearly.</h2>
        <p>
          These files are provided for coverage, school communications and community partners. Keep the logos unaltered,
          credit {publication.identity.shortName} when using publication images, and{" "}
          <a href={publication.urls.contact}>contact the newsroom</a> for permissions, original files or b-roll requests.
        </p>
      </section>

      <section className="media-kit-section" aria-labelledby="media-kit-logos-heading">
        <div className="media-kit-section-heading">
          <h2 id="media-kit-logos-heading">Logos</h2>
          <p>Official logo files for web, print, social and video.</p>
        </div>

        <div className="media-kit-logo-grid">
          {logoAssets.map((asset) => (
            <article className="media-kit-logo-card" key={asset.title}>
              <div className={`media-kit-logo-preview${asset.previewTone === "dark" ? " media-kit-logo-preview-dark" : ""}`}>
                <img src={asset.files[0].href} alt="" loading="lazy" />
              </div>
              <div className="media-kit-card-body">
                <h3>{asset.title}</h3>
                <p>{asset.description}</p>
                <div className="media-kit-card-actions">
                  {asset.files.map((file) => (
                    <a key={file.href} href={file.href} download aria-label={`Download ${asset.title}, ${file.format}`}>
                      {file.format}
                      <span>{file.size}</span>
                    </a>
                  ))}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="media-kit-section" aria-labelledby="media-kit-fonts-heading">
        <div className="media-kit-section-heading">
          <h2 id="media-kit-fonts-heading">Typography</h2>
          <p>The typefaces behind {publication.identity.shortName}, and what each one is for.</p>
        </div>

        <div className="media-kit-font-grid">
          {fontAssets.map((font) => (
            <article className="media-kit-font-card" key={font.name}>
              {font.sample === "logo" && logoAssets[0] ? (
                <p className="media-kit-font-sample">
                  <img src={logoAssets[0].files[0].href} alt={`${publication.identity.shortName} logo lettering`} />
                </p>
              ) : (
                <p className={`media-kit-font-sample ${font.className}`}>{font.sample}</p>
              )}
              <h3>{font.name}</h3>
              <p>{font.role}</p>
            </article>
          ))}
        </div>
      </section>

      {isWeeklyWildcatTheme ? (
        <section className="media-kit-section" aria-labelledby="media-kit-colors-heading">
          <div className="media-kit-section-heading">
            <h2 id="media-kit-colors-heading">Colors</h2>
            <p>
              Maroon is the only accent color. Pair it with white and ink; do not add a second brand color such as gold.
            </p>
          </div>

          <div className="media-kit-color-grid">
            {weeklyWildcatColors.map((color) => (
              <article className="media-kit-color-card" key={color.hex}>
                <div className="media-kit-color-swatch" style={{ background: color.hex }} />
                <h3>{color.name}</h3>
                <p className="media-kit-card-meta">{color.hex.toUpperCase()}</p>
                <p>{color.role}</p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      <section className="media-kit-section" aria-labelledby="media-kit-images-heading">
        <div className="media-kit-section-heading">
          <h2 id="media-kit-images-heading">Photos and B-Roll</h2>
          <p>Recent photos from our stories. Please keep the credit with each one.</p>
        </div>

        {mediaImages.length ? (
          <div className="media-kit-image-grid">
            {mediaImages.map(({ post, image }) => {
              const credit = getImageCredit(image);
              const storyHref = getPostHref(post);

              return (
                <article className="media-kit-image-card" key={`${post.id}-${image.id}`}>
                  <a className="media-kit-image-frame" href={storyHref}>
                    <img
                      src={image.source_url}
                      alt={getImageAlt(image)}
                      width={image.media_details?.width}
                      height={image.media_details?.height}
                      loading="lazy"
                    />
                  </a>
                  <div className="media-kit-card-body">
                    <p className="media-kit-card-meta">{credit ? `Credit: ${credit}` : `${publication.identity.shortName} image`}</p>
                    <h3>{stripHtml(post.title.rendered)}</h3>
                    <div className="media-kit-card-actions">
                      <a href={image.source_url} download>
                        Download
                      </a>
                      <a href={storyHref}>View story</a>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <p className="empty-state">Publication images will appear here as stories with featured media are published.</p>
        )}

        <div className="media-kit-broll-panel">
          <div>
            <h3>Need video or original files?</h3>
            <p>
              For clips from campus events, interviews or sports coverage, send the newsroom your deadline, how you plan to
              use them and the format you need.
            </p>
          </div>
          <a href={publication.urls.contact}>Contact the newsroom</a>
        </div>
      </section>

      <section className="media-kit-section media-kit-team-section" aria-labelledby="media-kit-team-heading">
        <div className="media-kit-section-heading">
          <h2 id="media-kit-team-heading">Our Team</h2>
          <p>Meet the students and contributors behind {publication.identity.shortName}.</p>
        </div>
        <AuthorDirectory />
      </section>
    </main>
  );
}
