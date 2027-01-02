import { copyFile, link, mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { CARD_THUMBNAIL_PATH_PREFIX, cardThumbnailSourcePath } from "../lib/card-thumbnails.ts";

/** Every thumbnail path a built page names, in `src` or `srcset`. */
const REFERENCE = new RegExp(`${CARD_THUMBNAIL_PATH_PREFIX}images/[0-9a-f]{2}/[a-z0-9-]+\\.(?:webp|jpg)`, "g");

async function* htmlFiles(directory: string): AsyncGenerator<string> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* htmlFiles(file);
    else if (entry.name.endsWith(".html")) yield file;
  }
}

/**
 * Copies each card thumbnail the built pages name from its prepared file
 * (lib/card-thumbnails.ts). Reading the output, not the route renderer, also
 * covers pages Astro restored from its incremental cache.
 */
export async function materializeCardThumbnails(outDir: string) {
  const wanted = new Set<string>();
  for await (const file of htmlFiles(outDir)) {
    for (const match of (await readFile(file, "utf8")).matchAll(REFERENCE)) wanted.add(match[0]);
  }
  for (const publicPath of wanted) {
    const source = path.join(outDir, cardThumbnailSourcePath(publicPath));
    const target = path.join(outDir, publicPath);
    await mkdir(path.dirname(target), { recursive: true });
    await rm(target, { force: true });
    await link(source, target).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") throw new Error(`A card names ${publicPath}, but its prepared file is not in the export.`);
      await copyFile(source, target);
    });
  }
  return wanted.size;
}
