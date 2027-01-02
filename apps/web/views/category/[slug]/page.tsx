import type { Metadata } from "@/lib/metadata";
import { notFound } from "@/lib/static-not-found";
import { SectionHeader } from "@/components/SectionHeader";
import { StoryPackage } from "@/components/StoryPackage";
import { filterGeneralEditorialPosts, isHiddenCategory } from "@/lib/content";
import { decodeHtml, stripHtml } from "@/lib/format";
import { buildPageMetadata, getBreadcrumbSchema, serializeJsonLd } from "@/lib/seo";
import { getCategorySeoDescription } from "@/lib/sections";
import { getCategoryBySlug, getPostsByCategory } from "@/lib/public-content";

type CategoryPageProps = {
  params: Promise<{
    slug: string;
  }>;
};

export async function getMetadata({ params }: CategoryPageProps): Promise<Metadata> {
  const { slug } = await params;

  const category = await getCategoryBySlug(slug);

  if (!category) {
    return {};
  }

  const categoryName = decodeHtml(category.name);
  const posts = filterGeneralEditorialPosts(await getPostsByCategory(category.id));

  return buildPageMetadata({
    title: categoryName,
    description: getCategorySeoDescription({ slug: category.slug, name: categoryName, description: stripHtml(category.description ?? "") }),
    path: `/category/${category.slug}/`,
    noIndex: posts.length === 0
  });
}

export default async function CategoryPage({ params }: CategoryPageProps) {
  const { slug } = await params;

  const category = await getCategoryBySlug(slug);

  if (!category) {
    notFound();
  }

  if (isHiddenCategory(category)) {
    notFound();
  }

  const posts = filterGeneralEditorialPosts(await getPostsByCategory(category.id));
  const categoryName = decodeHtml(category.name);
  const description = stripHtml(category.description ?? "").trim();
  // A description that only repeats the section's name says nothing.
  const categoryDescription = description.toLowerCase() === categoryName.toLowerCase() ? undefined : description || undefined;
  const breadcrumbSchema = getBreadcrumbSchema([
    { name: "Home", path: "/" },
    { name: categoryName, path: `/category/${category.slug}/` }
  ]);

  return (
    <main className="section-page-shell category-page-shell">
      <script
        id="category-breadcrumb-json-ld"
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: serializeJsonLd(breadcrumbSchema) }}
      />
      <SectionHeader title={categoryName} description={categoryDescription} level={1} />

      {posts.length > 0 ? (
        <StoryPackage posts={posts} showCategory={false} priority />
      ) : (
        <p className="empty-state">No published posts are available in {categoryName} yet.</p>
      )}
    </main>
  );
}
