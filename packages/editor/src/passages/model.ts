/**
 * The passages of a Story body, as things people talk about: a paragraph, a
 * heading, a quote, a list, or a Byline block (docs/collaborative-writing.md#comparing).
 *
 * Every comparison, suggestion, merge and restore in the newsroom works on
 * these, never on serialized JSON: a passage's words are tokens that keep
 * their formatting and links, and a block is its fields. Pure and shared by
 * the server and the browser; no Lexical, React or server imports.
 */
export type SerializedNode = { type?: string; children?: SerializedNode[]; [key: string]: unknown };
export type SerializedBody = { root: { children?: SerializedNode[]; [key: string]: unknown } };

/**
 * One word, run of space or mark of punctuation, with how it looks. `link` is
 * the link around it; `atom` is something inline that isn't text (a line
 * break, an inline block); `item` starts a list item.
 */
export type Token = { text: string; format: number; style: string; link: string | null; atom: string | null; item: string | null };

export type Passage = {
  kind: "text" | "block";
  /** "paragraph", "heading", "quote", "list", or the node type of a block ("block", "upload"). */
  type: string;
  /** What a reader would notice: heading level, alignment, indent, list type. */
  attrs: Record<string, string | number>;
  tokens: Token[];
  text: string;
  /** A Byline block's own type and stable id. */
  blockType: string | null;
  blockId: string | null;
  fields: Record<string, unknown> | null;
  node: SerializedNode;
  /** Equal exactly when two passages say and look the same. */
  key: string;
};

const TEXT_TYPES = new Set(["paragraph", "heading", "quote", "list"]);
const LINKS = new Set(["link", "autolink"]);
const TEXT_KEYS = new Set(["type", "version", "text", "format", "detail", "mode", "style"]);

/** JSON with sorted keys: equal values give equal strings. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).filter(([, inner]) => inner !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : entry) ?? "null";
}

/** Words, single spaces and single marks, so "lunch." and "lunch" share the word. */
export const splitWords = (text: string): string[] => text.match(/\s|[\p{L}\p{N}'’-]+|[^\s]/gu) ?? [];

export const tokenKey = (token: Token) => `${token.text}\u0001${token.format}\u0001${token.style}\u0001${token.link ?? ""}\u0001${token.atom ?? ""}\u0001${token.item ?? ""}`;
/** The same words, however they are formatted. */
export const tokenWords = (token: Token) => `${token.text}\u0001${token.atom ?? ""}\u0001${token.item ?? ""}`;

const without = (node: SerializedNode, ...keys: string[]) => Object.fromEntries(Object.entries(node).filter(([key]) => !keys.includes(key)));

export type ItemAttrs = { depth: number; list: string; checked?: boolean; format?: string | number };

/** Inline content as tokens, or null when there is something here a word-level change can't be made to. */
function inlineTokens(nodes: readonly SerializedNode[], link: string | null, out: Token[]): boolean {
  // Neighbours that look the same are one run of text, however the editor happened to split them.
  const children: SerializedNode[] = [];
  for (const node of nodes) {
    const last = children.at(-1);
    if (last?.type === "text" && node.type === "text" && Object.keys(node).every((key) => key === "text" || key === "version" || (last[key] ?? 0) === (node[key] ?? 0))) children[children.length - 1] = { ...last, text: String(last.text ?? "") + String(node.text ?? "") };
    else children.push(node);
  }
  for (const child of children) {
    if (child.type === "text") {
      if ((child.detail ?? 0) !== 0 || (child.mode ?? "normal") !== "normal" || Object.keys(child).some((key) => !TEXT_KEYS.has(key))) return false;
      for (const text of splitWords(String(child.text ?? ""))) out.push({ text, format: Number(child.format ?? 0), style: String(child.style ?? ""), link, atom: null, item: null });
    } else if (LINKS.has(child.type ?? "") && link === null) {
      if (!inlineTokens(child.children ?? [], stable(without(child, "children")), out)) return false;
    } else if (child.type === "linebreak" || child.type === "tab" || child.type === "inlineBlock") {
      out.push({ text: child.type === "linebreak" ? "\n" : child.type === "tab" ? "\t" : "", format: 0, style: "", link, atom: stable(child), item: null });
    } else return false;
  }
  return true;
}

function listTokens(list: SerializedNode, depth: number, out: Token[]): boolean {
  for (const item of list.children ?? []) {
    if (item.type !== "listitem") return false;
    const children = item.children ?? [];
    if (children.length === 1 && children[0]!.type === "list") {
      if (!listTokens(children[0]!, depth + 1, out)) return false;
      continue;
    }
    const attrs: ItemAttrs = { depth, list: String(list.listType ?? "bullet"), ...(typeof item.checked === "boolean" ? { checked: item.checked } : {}), ...(item.format ? { format: item.format as string } : {}) };
    out.push({ text: "", format: 0, style: "", link: null, atom: null, item: stable(attrs) });
    if (!inlineTokens(children, null, out)) return false;
  }
  return true;
}

function inlineNodes(tokens: readonly Token[]): SerializedNode[] {
  const nodes: SerializedNode[] = [];
  let index = 0;
  const run = (link: string | null): SerializedNode[] => {
    const children: SerializedNode[] = [];
    while (index < tokens.length && tokens[index]!.link === link) {
      const token = tokens[index]!;
      index += 1;
      if (token.atom !== null) { children.push(JSON.parse(token.atom) as SerializedNode); continue; }
      const last = children.at(-1);
      if (last?.type === "text" && last.format === token.format && last.style === token.style) last.text = String(last.text) + token.text;
      else children.push({ type: "text", version: 1, text: token.text, format: token.format, detail: 0, mode: "normal", style: token.style });
    }
    return children;
  };
  while (index < tokens.length) {
    const link = tokens[index]!.link;
    const children = run(link);
    if (link === null) nodes.push(...children);
    else nodes.push({ ...(JSON.parse(link) as SerializedNode), children });
  }
  return nodes;
}

function listNode(shell: SerializedNode, tokens: readonly Token[]): SerializedNode {
  type Open = { node: SerializedNode; list: string; count: number };
  const items: Array<{ attrs: ItemAttrs; tokens: Token[] }> = [];
  for (const token of tokens) {
    if (token.item !== null) items.push({ attrs: JSON.parse(token.item) as ItemAttrs, tokens: [] });
    else if (items.length) items.at(-1)!.tokens.push(token);
    else items.push({ attrs: { depth: 0, list: String(shell.listType ?? "bullet") }, tokens: [token] });
  }
  const make = (list: string): SerializedNode => ({ type: "list", version: 1, direction: shell.direction ?? null, format: "", indent: 0, listType: list, start: 1, tag: list === "number" ? "ol" : "ul", children: [] });
  const root: SerializedNode = { ...shell, children: [] };
  const open: Open[] = [{ node: root, list: String(shell.listType ?? "bullet"), count: Number(shell.start ?? 1) }];
  const add = (level: Open, children: SerializedNode[], attrs: Partial<ItemAttrs>, depth: number, counts: boolean) => {
    (level.node.children as SerializedNode[]).push({ type: "listitem", version: 1, direction: shell.direction ?? null, format: attrs.format ?? "", indent: depth, value: level.count, ...(attrs.checked === undefined ? {} : { checked: attrs.checked }), children });
    if (counts) level.count += 1;
  };
  for (const { attrs, tokens: words } of items) {
    while (open.length - 1 > attrs.depth) open.pop();
    while (open.length - 1 < attrs.depth) {
      const nested = make(attrs.list);
      add(open.at(-1)!, [nested], {}, open.length - 1, false);
      open.push({ node: nested, list: attrs.list, count: 1 });
    }
    if (attrs.depth > 0 && open.at(-1)!.list !== attrs.list) {
      open.pop();
      const nested = make(attrs.list);
      add(open.at(-1)!, [nested], {}, open.length - 1, false);
      open.push({ node: nested, list: attrs.list, count: 1 });
    }
    add(open.at(-1)!, inlineNodes(words), attrs, attrs.depth, true);
  }
  return root;
}

function readAttrs(node: SerializedNode): Passage["attrs"] {
  const attrs: Passage["attrs"] = {};
  if (node.type === "heading") attrs.tag = String(node.tag ?? "h2");
  if (node.type === "list") { attrs.listType = String(node.listType ?? "bullet"); if (Number(node.start ?? 1) !== 1) attrs.start = Number(node.start); }
  if (typeof node.format === "string" && node.format) attrs.align = node.format;
  if (node.indent) attrs.indent = Number(node.indent);
  return attrs;
}

export function toPassage(node: SerializedNode): Passage {
  const type = node.type ?? "";
  if (TEXT_TYPES.has(type)) {
    const tokens: Token[] = [];
    if (type === "list" ? listTokens(node, 0, tokens) : inlineTokens(node.children ?? [], null, tokens)) return textPassage(type, readAttrs(node), tokens, node);
  }
  const fields = node.fields && typeof node.fields === "object" ? node.fields as Record<string, unknown> : null;
  return {
    kind: "block", type, attrs: {}, tokens: [], text: blockText(node),
    blockType: typeof fields?.blockType === "string" ? fields.blockType : null, blockId: typeof fields?.id === "string" ? fields.id : null,
    fields, node, key: `block:${type}:${stable(fields ?? without(node, "version", "direction"))}`
  };
}

function textPassage(type: string, attrs: Passage["attrs"], tokens: Token[], node: SerializedNode): Passage {
  return { kind: "text", type, attrs, tokens, text: tokensText(tokens), blockType: null, blockId: null, fields: null, node, key: `text:${type}:${stable(attrs)}:${tokens.map(tokenKey).join("\u0002")}` };
}

/** What tokens read as, one list item per line. */
export function tokensText(tokens: readonly Token[]): string {
  return tokens.map((token) => (token.item !== null ? "\n" : token.text)).join("").replace(/^\n/, "");
}

/** The words inside a block's fields, for showing which block it is. */
function blockText(node: SerializedNode): string {
  const found: string[] = [];
  const visit = (value: unknown, key: string) => {
    if (typeof value === "string") { if (/^(text|caption|title|heading|label|quote|attribution|headline|description|credit|body|name)$/i.test(key) && value.trim()) found.push(value.trim()); }
    else if (Array.isArray(value)) for (const entry of value) visit(entry, key);
    else if (value && typeof value === "object") for (const [name, entry] of Object.entries(value)) if (name !== "blockName" && name !== "blockType") visit(entry, name);
  };
  if (node.fields) visit(node.fields, "");
  const words = (entry: SerializedNode): string => (entry.type === "text" ? String(entry.text ?? "") : (entry.children ?? []).map(words).join(" "));
  if (!found.length && node.children) found.push(words(node).trim());
  return found.join(" · ").slice(0, 2000);
}

/** A text passage with other words (or another shape) as a stored node, keeping everything else about it. */
export function withTokens(passage: Passage, tokens: readonly Token[], change: { type?: string; attrs?: Passage["attrs"] } = {}): Passage {
  const type = change.type ?? passage.type;
  const attrs = change.attrs ?? passage.attrs;
  const base = type === passage.type ? without(passage.node, "children", "tag", "listType", "start") : { type, version: 1, direction: passage.node.direction ?? null, ...(type === "paragraph" ? { textFormat: 0, textStyle: "" } : {}) };
  const shell: SerializedNode = {
    ...base as SerializedNode, format: attrs.align ?? "", indent: attrs.indent ?? 0,
    ...(type === "heading" ? { tag: attrs.tag ?? "h2" } : {}),
    ...(type === "list" ? { listType: attrs.listType ?? "bullet", start: attrs.start ?? 1, tag: attrs.listType === "number" ? "ol" : "ul" } : {})
  };
  const list = [...tokens];
  if (type === "list" && list[0]?.item == null) list.unshift({ text: "", format: 0, style: "", link: null, atom: null, item: stable({ depth: 0, list: String(attrs.listType ?? "bullet") } satisfies ItemAttrs) });
  // A list turned into a paragraph keeps its items on their own lines.
  const words = type === "list" ? list : list.flatMap((token, index) => (token.item === null ? [token] : index === 0 ? [] : [lineBreak()]));
  const node = type === "list" ? listNode(shell, words) : { ...shell, children: inlineNodes(words) };
  return textPassage(type, readAttrs(node), words, node);
}

const lineBreak = (): Token => ({ text: "\n", format: 0, style: "", link: null, atom: stable({ type: "linebreak", version: 1 }), item: null });

export function plainTokens(text: string, like?: Token | null): Token[] {
  return text.split("\n").flatMap((line, index) => [
    ...(index ? [lineBreak()] : []),
    ...splitWords(line).map((word) => ({ text: word, format: like?.format ?? 0, style: like?.style ?? "", link: null, atom: null, item: null }))
  ]);
}

export function plainPassage(text: string, type: "paragraph" | "heading" | "quote" = "paragraph", tag = "h2"): Passage {
  const node: SerializedNode = { type, version: 1, direction: null, format: "", indent: 0, ...(type === "heading" ? { tag } : {}), ...(type === "paragraph" ? { textFormat: 0, textStyle: "" } : {}), children: inlineNodes(plainTokens(text)) };
  return toPassage(node);
}

export function bodyPassages(body: SerializedBody | null | undefined): Passage[] {
  return (body?.root?.children ?? []).map(toPassage);
}

/** Put passages back into a body. An empty article keeps one empty paragraph, as the editor does. */
export function toBody(like: SerializedBody | null | undefined, nodes: readonly SerializedNode[]): SerializedBody {
  const shell = like?.root ? without(like.root, "children") : { type: "root", version: 1, direction: null, format: "", indent: 0 };
  return { root: { ...shell, children: nodes.length ? [...nodes] : [plainPassage("").node] } };
}

const LABELS: Record<string, string> = { paragraph: "Paragraph", quote: "Quote", list: "List", heading: "Heading", horizontalrule: "Divider", upload: "Media" };
const BLOCK_LABELS: Record<string, string> = { photo: "Photo", gallery: "Gallery", editorsNote: "Editor’s note", reportedQuote: "Quote", portraitText: "Portrait", visualChapter: "Visual chapter", annotatedImage: "Annotated image", dataProject: "Data project", repositoryInteractive: "Interactive" };

export function passageLabel(passage: Pick<Passage, "type" | "blockType" | "attrs">): string {
  if (passage.blockType) return BLOCK_LABELS[passage.blockType] ?? passage.blockType.replace(/([A-Z])/g, " $1").replace(/^./, (first) => first.toUpperCase()).toLowerCase().replace(/^./, (first) => first.toUpperCase());
  if (passage.type === "heading") return `Heading ${String(passage.attrs.tag ?? "h2").slice(1)}`;
  return LABELS[passage.type] ?? "Block";
}

/** Where each token starts in a passage read as positions (one per character, one for anything else inline), and how many list items begin before it. */
export function tokenStarts(tokens: Passage["tokens"]): { starts: number[]; items: number[] } {
  const starts: number[] = [];
  const items: number[] = [];
  let at = 0;
  let count = 0;
  for (const token of tokens) {
    starts.push(at);
    items.push(count);
    if (token.item !== null) count += 1;
    else at += token.atom !== null ? 1 : token.text.length;
  }
  return { starts: [...starts, at], items: [...items, count] };
}

/** What a passage says at those positions: the same text the editor's canvas gives. */
export const spotText = (passage: Pick<Passage, "tokens">): string => passage.tokens.map((token) => (token.item !== null ? "" : token.atom !== null ? "\uFFFC" : token.text)).join("");
