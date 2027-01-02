import type { Metadata } from "@/lib/metadata";
import { SectionHeader } from "@/components/SectionHeader";
import { StoryPackage } from "@/components/StoryPackage";
import { filterGeneralEditorialPosts } from "@/lib/content";
import { buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";
import { getPublicationConfig } from "@/lib/publication";
import { getAllPosts } from "@/lib/public-content";

const publication = getPublicationConfig();

export const metadata: Metadata = {
  ...buildPageMetadata({
    title: "All Stories",
    description: `Latest reporting, features, opinion, sports and culture from ${publication.identity.shortName}.`,
    path: "/stories/"
  })
};

export default async function StoriesPage() {
  const posts = filterGeneralEditorialPosts(await getAllPosts());
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name: "All Stories", path: "/stories/" }
  ]);

  return (
    <main className="section-page-shell stories-page-shell">
      <script
        id="stories-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />
      <SectionHeader
        title="All Stories"
        description={`Latest reporting, features, opinion, sports and culture from ${publication.identity.shortName}.`}
        level={1}
      />

      {posts.length > 0 ? (
        <StoryPackage posts={posts} priority />
      ) : (
        <p className="empty-state">No published stories are available yet.</p>
      )}
    </main>
  );
}
