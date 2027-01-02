import path from "node:path";
import { fileURLToPath } from "node:url";
import { materializeCardThumbnails } from "./card-thumbnails.mts";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const count = await materializeCardThumbnails(path.join(projectRoot, "out"));
console.log(`Generated ${count} card thumbnail file(s).`);
