// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { publicationMediaPath, publicSnapshotContributor, type PublicationImageManifest } from "@byline/content";
import { ArticleView } from "@byline/ui";
import { CARD_THUMBNAIL_PATH_PREFIX, cardThumbnailSourcePath } from "@/lib/card-thumbnails";
import { materializeCardThumbnails } from "@/scripts/card-thumbnails.mts";
import { verifyPublicationMedia } from "@/scripts/verify-static-export.mjs";
import { dataEmbedSnapshot } from "./fixtures/data-embed";

/**
 * Google Images indexes an image file with every page it appears on, so the
 * photos on an article's "Related Stories" and "More by" cards are separate
 * noindexed files (lib/card-thumbnails.ts), and a story's own photos are not.
 */

/** Stand-in bytes for every prepared file, by public path. */
const files = new Map<string, Buffer>();

function file(name: string, label: string, width: number, height: number) {
  const data = Buffer.from(`${name} ${label}`);
  const sha256 = createHash("sha256").update(data).digest("hex");
  const publicPath = publicationMediaPath({ kind: "image", filename: `${name}.jpg`, label, sha256, mimeType: "image/webp" });
  files.set(publicPath, data);
  return { sha256, bytes: data.length, mimeType: "image/webp" as const, publicPath, width, height };
}

function photo(id: number, name: string, options: { squareCrop?: boolean } = {}) {
  const single = (label: string, width: number, height: number) => ({ ...file(name, label, width, height), origin: "auto" as const });
  const manifest: PublicationImageManifest = {
    schemaVersion: 1,
    recipeVersion: 1,
    kind: "image",
    source: { width: 2560, height: 1707, animated: false, hasAlpha: false },
    focalPoint: { x: 50, y: 50 },
    natural: [320, 640, 960, 1440, 1920, 2560].map((width) => file(name, `w${width}`, width, Math.round(width / 1.5))),
    crops: options.squareCrop ? { square: { rect: { x: 0.1, y: 0, w: 0.66, h: 1 }, renditions: [480, 960].map((width) => file(name, `square-${width}`, width, width)) } } : {},
    seo: { "16x9": single("seo-wide", 2560, 1440), "4x3": single("seo-standard", 2276, 1707), "1x1": single("seo-square", 1707, 1707) },
    social: single("social", 1200, 630),
    animation: null,
    warnings: []
  };
  return { id, filename: `${name}.jpg`, kind: "image" as const, alt: `Photo of ${name}`, creator: "", credit: "", copyright: "", license: "", manifest };
}

const person = { id: 1, name: "Alex Rivera", slug: "", pronouns: "", newsroomRole: "Writer", shortBio: "", bio: "", status: "active" as const, portrait: null, directoryVisible: false, hasProfilePage: false, publicEmail: "", socials: [] };
const writer = publicSnapshotContributor(person);

function snapshot() {
  const base = dataEmbedSnapshot();
  const template = base.datasets.stories[0]!;
  const sections = base.datasets.sections.map((entry) => ({ key: `section-${entry.id}`, name: entry.name, href: entry.href }));
  const story = (id: number, slug: string, sectionSlug: string, image: number, contributors: (typeof writer)[] = []) => {
    const section = sections.find((entry) => entry.href === `/category/${sectionSlug}/`)!;
    const href = `/2026/11/10/${sectionSlug}/${slug}/`;
    return {
      ...template, id, slug, title: slug, titleHtml: slug, href, url: `https://weeklywildcat.com${href}`, image,
      section, sections: [section], sectionKeys: [section.key], contributors, contributorKeys: contributors.flatMap((person) => person.keys),
      body: { format: "byline-v1" as const, version: 1 as const, media: {}, nodes: [{ type: "paragraph" as const, children: [{ type: "text" as const, text: slug }] }] }
    };
  };
  const datasets = {
    ...base.datasets,
    people: [person],
    stories: [
      story(1, "national-finish", "news", 101, [writer]),
      story(2, "academic-team", "news", 102),
      story(3, "marching-band", "news", 103),
      story(4, "spring-play", "sports", 104, [writer])
    ],
    media: [photo(101, "national-finish"), photo(102, "academic-team"), photo(103, "marching-band", { squareCrop: true }), photo(104, "spring-play")]
  };
  return { ...base, datasets, counts: Object.fromEntries(Object.entries(datasets).map(([key, rows]) => [key, rows.length])), data: { projects: [], releases: [] } };
}

let directory = "";
let native: typeof import("@/lib/native-article");
let store: typeof import("@/lib/native-snapshot");
let markup = "";

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "byline-cards-"));
  writeFileSync(path.join(directory, "snapshot.json"), JSON.stringify(snapshot()));
  vi.stubEnv("BYLINE_PREPARED_SNAPSHOT_FILE", path.join(directory, "snapshot.json"));
  vi.resetModules();
  native = await import("@/lib/native-article");
  store = await import("@/lib/native-snapshot");
  markup = renderToStaticMarkup(<ArticleView presentation={native.nativeArticlePresentation(store.nativeStory(1)!)} />);
});

afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html");
const urls = (image: Element) => [image.getAttribute("src")!, ...(image.getAttribute("srcset") ?? "").split(", ").map((entry) => entry.split(" ")[0]!)];

describe("article card photos", () => {
  it("point Related Stories and More by cards at thumbnails only", () => {
    const page = parse(markup);
    for (const heading of ["related-stories-heading", "more-by-author-heading"]) {
      const images = [...page.querySelectorAll(`section[aria-labelledby="${heading}"] img`)];
      expect(images.length).toBeGreaterThan(0);
      for (const url of images.flatMap(urls)) expect(url.startsWith(`${CARD_THUMBNAIL_PATH_PREFIX}images/`)).toBe(true);
    }
  });

  it("never point a story's own photo at a thumbnail", () => {
    const own = [...parse(markup).querySelectorAll(".article-header img.featured-image, .article-header .featured-image img")];
    expect(own).toHaveLength(1);
    expect(own.flatMap(urls).every((url) => url.startsWith("/_byline/media/images/"))).toBe(true);
    // Nothing outside the cards uses one.
    const page = parse(markup);
    page.querySelectorAll(".story-teaser").forEach((card) => card.remove());
    expect(page.body.innerHTML).not.toContain(CARD_THUMBNAIL_PATH_PREFIX);

    // The same photo, on its own story, is the indexable file.
    const theirs = native.nativeArticlePresentation(store.nativeStory(2)!).image!;
    expect(theirs.src).toContain("/_byline/media/images/");
    expect(theirs.srcSet).not.toContain(CARD_THUMBNAIL_PATH_PREFIX);
  });

  it("offer every size up to the widest a card is drawn, including an editor's square crop", () => {
    const cards = native.nativeArticlePresentation(store.nativeStory(1)!).relatedStories;
    const widths = (id: number) => cards.find((card) => card.id === id)!.image!.srcSet!.split(", ").map((entry) => entry.split(" ")[1]);
    expect(widths(2)).toEqual(["320w", "640w", "960w", "1440w", "1920w"]);
    expect(widths(3)).toEqual(["480w", "960w"]);
  });

  it("leave cards outside articles (coverage and section pages) as they were", () => {
    expect(native.nativeArticleCard(store.nativeStory(2)!, { shape: "square", sizes: "360px" }).image!.src).toContain("/_byline/media/images/");
  });

  it("link the card photo without a second tab stop or a second link for screen readers", () => {
    const cards = [...parse(markup).querySelectorAll(".story-teaser")];
    expect(cards.length).toBeGreaterThan(0);
    for (const card of cards) {
      const link = card.querySelector("img")!.closest("a")!;
      expect(link.getAttribute("href")).toBe(card.querySelector("h2 a")!.getAttribute("href"));
      expect(link.getAttribute("tabindex")).toBe("-1");
      expect(link.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("copies exactly the thumbnails the built pages name, byte for byte", async () => {
    const out = path.join(directory, "out");
    for (const [publicPath, data] of files) {
      mkdirSync(path.dirname(path.join(out, publicPath)), { recursive: true });
      writeFileSync(path.join(out, publicPath), data);
    }
    writeFileSync(path.join(out, "index.html"), markup);
    const named = new Set([...parse(markup).querySelectorAll(".story-teaser img")].flatMap(urls));
    expect(await materializeCardThumbnails(out)).toBe(named.size);
    for (const publicPath of named) expect(readFileSync(path.join(out, publicPath)).equals(files.get(cardThumbnailSourcePath(publicPath))!)).toBe(true);
    // The story's own files have no copy.
    const lead = native.nativeArticlePresentation(store.nativeStory(1)!).image!.src;
    expect(existsSync(path.join(out, lead.replace("/_byline/media/", CARD_THUMBNAIL_PATH_PREFIX)))).toBe(false);
    await expect(verifyPublicationMedia(out)).resolves.toBe(files.size);

    // A card naming a file the export lacks fails the build.
    const missing = [...named][0]!;
    rmSync(path.join(out, cardThumbnailSourcePath(missing)));
    await expect(materializeCardThumbnails(out)).rejects.toThrow(/prepared file is not in the export/);
  });
});
