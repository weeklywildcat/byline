#!/usr/bin/env node
/**
 * Makes Payload's Lexical Block, Inline Block and Link nodes constructible
 * without an argument, which @lexical/yjs requires: it creates a fresh node
 * of every registered type (`new klass()`) to learn which properties to sync,
 * and again for every node a collaborator inserts. Payload 3.92.1 destructures
 * the constructor's argument, so `new BlockNode()` throws. The change gives
 * that argument a default (`= {}`) and nothing else; every existing call
 * passes an object and behaves exactly as before.
 *
 * Runs after `npm ci` (root `postinstall`, and explicitly in the newsroom
 * image). Idempotent. Fails loudly when Payload's files no longer match, so
 * an upgrade cannot silently ship an editor that breaks under collaboration.
 * Remove once Payload ships default constructor arguments
 * (docs/adr/0001-collaborative-editing.md#payload-nodes).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const EXPECTED_VERSION = "3.92.1";
// `constructor({ cacheBuster, fields, ... })` or `constructor({ id, fields = {...}, key })`, minified or not.
const CONSTRUCTOR = /constructor\(\{(\s*(?:cacheBuster|id)\b[\s\S]*?)\}\)(\s*)\{/g;
const PATCHED = /constructor\(\{\s*(?:cacheBuster|id)\b[\s\S]*?\}\s*=\s*\{\}\)\s*\{/g;

function packageDirs(start) {
  const found = [];
  const visit = (dir, depth) => {
    const candidate = join(dir, "node_modules", "@payloadcms", "richtext-lexical");
    if (existsSync(join(candidate, "package.json"))) found.push(candidate);
    if (depth === 0) return;
    for (const group of ["apps", "packages"]) {
      const base = join(dir, group);
      if (!existsSync(base)) continue;
      for (const name of readdirSync(base)) visit(join(base, name), depth - 1);
    }
  };
  visit(start, 1);
  return found;
}

/** Files and how many node constructors each must contain. */
function targets(dir) {
  const fixed = [
    ["dist/features/blocks/server/nodes/BlocksNode.js", 1],
    ["dist/features/blocks/server/nodes/InlineBlocksNode.js", 1],
    ["dist/features/link/nodes/LinkNode.js", 1]
  ];
  // The client bundle is split into hashed chunks; find the ones that define these nodes.
  const client = join(dir, "dist/exports/client");
  const bundled = readdirSync(client).filter((name) => name.endsWith(".js")).map((name) => `dist/exports/client/${name}`)
    .filter((path) => {
      const text = readFileSync(join(dir, path), "utf8");
      return (text.match(CONSTRUCTOR) ?? []).length + (text.match(PATCHED) ?? []).length > 0;
    })
    .map((path) => [path, 0]);
  return [...fixed, ...bundled];
}

let changed = 0;
let total = 0;
const dirs = packageDirs(root);
if (dirs.length === 0) {
  console.warn("patch-payload-lexical: @payloadcms/richtext-lexical is not installed here; nothing to patch.");
  process.exit(0);
}
for (const dir of dirs) {
  const version = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
  if (version !== EXPECTED_VERSION) {
    console.error(`patch-payload-lexical: expected @payloadcms/richtext-lexical ${EXPECTED_VERSION}, found ${version} in ${dir}. Re-check the node constructors and update this script.`);
    process.exit(1);
  }
  let clientConstructors = 0;
  for (const [path, expected] of targets(dir)) {
    const file = join(dir, path);
    const text = readFileSync(file, "utf8");
    const pending = text.match(CONSTRUCTOR)?.filter((match) => !/\}\s*=\s*\{\}\)/.test(match)) ?? [];
    const done = text.match(PATCHED) ?? [];
    const count = pending.length + done.length;
    if (path.startsWith("dist/exports/client/")) clientConstructors += count;
    else if (count !== expected) {
      console.error(`patch-payload-lexical: ${path} has ${count} node constructors, expected ${expected}.`);
      process.exit(1);
    }
    total += count;
    if (!pending.length) continue;
    const next = text.replace(CONSTRUCTOR, (match, params, space) => (/\}\s*=\s*\{\}\)/.test(match) ? match : `constructor({${params}}={})${space}{`));
    writeFileSync(file, next);
    changed += pending.length;
  }
  // ServerBlockNode, ServerInlineBlockNode and LinkNode, each bundled once for the browser.
  if (clientConstructors !== 3) {
    console.error(`patch-payload-lexical: found ${clientConstructors} node constructors in the client bundle, expected 3.`);
    process.exit(1);
  }
}
console.log(`patch-payload-lexical: ${total} constructors checked, ${changed} patched.`);
