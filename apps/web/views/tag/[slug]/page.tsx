import type { Metadata } from "@/lib/metadata";
import { notFound } from "@/lib/static-not-found";
import { SectionHeader } from "@/components/SectionHeader";
import { StoryPackage } from "@/components/StoryPackage";
import { decodeHtml, stripHtml } from "@/lib/format";
import { getPublicationConfig } from "@/lib/publication";
import { buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";
import { getAllPosts } from "@/lib/public-content";
import { getTagArchives, getTagHref } from "@/lib/tags";

type TagPageProps = {
  params: Promise<{
    slug: string;
  }>;
};

async function getTagArchive(slug: string) {
  return getTagArchives(await getAllPosts()).find(({ tag }) => tag.slug === slug) ?? null;
}

export async function getMetadata({ params }: TagPageProps): Promise<Metadata> {
  const { slug } = await params;
  const archive = await getTagArchive(slug);

  if (!archive) {
    return {};
  }

  const name = decodeHtml(archive.tag.name);

  return buildPageMetadata({
    // A topic can share its name with a section, so the title says which this is.
    title: `${name} stories`,
    description: stripHtml(archive.tag.description ?? "").trim() || `Stories about ${name} from ${getPublicationConfig().identity.name}.`,
    path: getTagHref(archive.tag)
  });
}

export default async function TagPage({ params }: TagPageProps) {
  const { slug } = await params;
  const archive = await getTagArchive(slug);

  if (!archive) {
    notFound();
  }

  const name = decodeHtml(archive.tag.name);
  const description = stripHtml(archive.tag.description ?? "").trim();
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name, path: getTagHref(archive.tag) }
  ]);

  return (
    <main className="section-page-shell category-page-shell">
      <script
        id="tag-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />
      {/* A description that only repeats the topic's name says nothing. */}
      <SectionHeader title={name} description={description.toLowerCase() === name.toLowerCase() ? undefined : description || undefined} level={1} />
      <StoryPackage posts={archive.posts} priority />
    </main>
  );
}
