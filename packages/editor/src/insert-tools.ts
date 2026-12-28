import { ARTICLE_BLOCK_FAMILIES, ARTICLE_BLOCK_TYPES, ARTICLE_BLOCKS, isPrivilegedBlockType, type ArticleBlockType } from "@byline/article-body";

/**
 * Everything a writer can add to a story, in one list. "/" and the Add menu
 * ("+", the Add bar) both draw this list and search it with `findInsertTools`,
 * so a tool is never in one and missing from the other
 * (docs/article-editor.md, "Insertion").
 */
export type TextTool = "paragraph" | "h2" | "h3" | "bullet" | "number";
export type ReferenceTool = "footnote" | "source";
export type InsertTool = { key: string; label: string; aliases: readonly string[]; description?: string; hint?: string } & (
  | { kind: "text"; text: TextTool }
  | { kind: "block"; block: ArticleBlockType }
  | { kind: "reference"; reference: ReferenceTool }
);
export type InsertToolGroup = { id: string; label: string; tools: InsertTool[] };

/** `hint` is the Markdown shortcut that does the same thing while typing. */
const TEXT: InsertTool[] = [
  { key: "text", kind: "text", text: "paragraph", label: "Text", aliases: ["paragraph", "body", "plain"] },
  { key: "heading", kind: "text", text: "h2", label: "Heading", aliases: ["h2", "heading 2", "title", "section", "subhead"], hint: "##" },
  { key: "subheading", kind: "text", text: "h3", label: "Subheading", aliases: ["h3", "heading 3", "smaller heading"], hint: "###" },
  { key: "bulleted-list", kind: "text", text: "bullet", label: "Bulleted list", aliases: ["ul", "unordered list", "bullets", "points"], hint: "-" },
  { key: "numbered-list", kind: "text", text: "number", label: "Numbered list", aliases: ["ol", "ordered list", "steps"], hint: "1." }
];

const REFERENCES: InsertTool[] = [
  { key: "footnote", kind: "reference", reference: "footnote", label: "Footnote", description: "A numbered note at the end of the story.", aliases: ["note", "reference"] },
  { key: "source", kind: "reference", reference: "source", label: "Source", description: "Where a claim comes from.", aliases: ["citation", "cite", "link", "reference"] }
];

/**
 * What this writer may add here. `privileged` tools are left out for staff who
 * cannot use them (the server enforces it either way); `wordsOnly` is
 * Suggesting, which covers words and leaves blocks to Writing.
 */
export function insertToolGroups({ privileged = false, wordsOnly = false }: { privileged?: boolean; wordsOnly?: boolean } = {}): InsertToolGroup[] {
  const text = { id: "text", label: "Text", tools: TEXT };
  if (wordsOnly) return [text];
  const blocks = ARTICLE_BLOCK_FAMILIES.map((family) => ({
    id: family.id as string,
    label: family.label,
    tools: ARTICLE_BLOCK_TYPES
      .filter((type) => ARTICLE_BLOCKS[type].family === family.id && (privileged || !isPrivilegedBlockType(type)))
      .map((type): InsertTool => ({ key: type, kind: "block", block: type, label: ARTICLE_BLOCKS[type].label, description: ARTICLE_BLOCKS[type].description, aliases: ARTICLE_BLOCKS[type].aliases }))
  }));
  return [text, ...blocks, { id: "references", label: "References", tools: REFERENCES }].filter((group) => group.tools.length > 0);
}

const plain = (value: string) => value.toLowerCase().replace(/[\s\-_]/g, "");

/** How well a tool answers a query (lower is better), or null when it does not. A name beats an alias. */
function rank(tool: InsertTool, query: string): number | null {
  const label = plain(tool.label);
  const aliases = tool.aliases.map(plain);
  if (label === query) return 0;
  if (label.startsWith(query)) return 1;
  if (tool.label.toLowerCase().split(/[^a-z0-9]+/).some((word) => word.startsWith(query))) return 2;
  if (aliases.includes(query)) return 3;
  if (aliases.some((alias) => alias.startsWith(query))) return 4;
  // One or two letters inside a word are noise ("or" in "Reported Quote").
  return query.length > 2 && [label, ...aliases].some((name) => name.includes(query)) ? 5 : null;
}

/** The groups that answer a query, best first; everything, in its usual order, for an empty one. */
export function findInsertTools(groups: InsertToolGroup[], query: string): InsertToolGroup[] {
  const wanted = plain(query);
  if (!wanted) return groups;
  return groups
    .map((group) => {
      const found = group.tools.flatMap((tool) => {
        const score = rank(tool, wanted);
        return score === null ? [] : [{ tool, score }];
      }).sort((a, b) => a.score - b.score);
      return { best: found[0]?.score ?? Infinity, group: { ...group, tools: found.map(({ tool }) => tool) } };
    })
    .filter(({ group }) => group.tools.length > 0)
    .sort((a, b) => a.best - b.best)
    .map(({ group }) => group);
}
