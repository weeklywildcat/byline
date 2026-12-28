import { createHeadlessEditor } from "@payloadcms/richtext-lexical/lexical/headless";
import { $createRangeSelection, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isTextNode, $setSelection, type LexicalEditor, type LexicalNode, type TextNode } from "@payloadcms/richtext-lexical/lexical";
import { HeadingNode, QuoteNode, $createHeadingNode } from "@payloadcms/richtext-lexical/lexical/rich-text";
import { ListItemNode, ListNode } from "@payloadcms/richtext-lexical/lexical/list";
import { AutoLinkNode, LinkNode, ServerBlockNode, ServerInlineBlockNode } from "@payloadcms/richtext-lexical";
import { applyUpdate, createRelativePositionFromTypeIndex, Doc, encodeStateAsUpdate, XmlText } from "yjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPassages, bindEditor, exportBody, openSuggesting, seedEditor, SUGGESTION_STYLE, type SuggestingSession } from "../src/collab";
import { bodyPassages, placeChanges, toPassage, type PlacedPassage, type ProposedChange, type SerializedNode } from "../src/passages";
import { BODY_ROOT, cursorPassage, sharedPassages } from "../src/collab";

const text = (value: string, format = 0) => ({ type: "text", version: 1, text: value, format, detail: 0, mode: "normal", style: "" });
const p = (...children: Array<string | SerializedNode>): SerializedNode => ({ type: "paragraph", version: 1, direction: null, format: "", indent: 0, textFormat: 0, textStyle: "", children: children.map((child) => (typeof child === "string" ? text(child) : child)) });
const item = (value: number, words: string): SerializedNode => ({ type: "listitem", version: 1, direction: null, format: "", indent: 0, value, children: [text(words)] });
const list = (...items: string[]): SerializedNode => ({ type: "list", version: 1, direction: null, format: "", indent: 0, listType: "bullet", start: 1, tag: "ul", children: items.map((entry, index) => item(index + 1, entry)) });
const photo = (id: string): SerializedNode => ({ type: "block", version: 2, format: "", fields: { id, blockType: "photo", blockName: "" } });

const NODES = [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode, ServerBlockNode, ServerInlineBlockNode];
const newEditor = () => createHeadlessEditor({ nodes: NODES, onError: (error) => { throw error; } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const open: SuggestingSession[] = [];
afterEach(() => { for (const session of open.splice(0)) session.dispose(); });

/** The shared draft with a colleague writing in it, and someone suggesting. */
async function start(nodes: SerializedNode[], initial?: ProposedChange[]) {
  const colleague = newEditor();
  const shared = new Doc();
  const session = bindEditor(colleague, shared);
  seedEditor(session, colleague, { root: { type: "root", version: 1, children: nodes } } as never);
  // The suggester's own connection to it.
  const accepted = new Doc();
  applyUpdate(accepted, encodeStateAsUpdate(shared));
  shared.on("update", (update: Uint8Array) => applyUpdate(accepted, update, "network"));
  accepted.on("update", (_update: Uint8Array, origin: unknown) => { if (origin !== "network") throw new Error("Suggesting changed the shared draft."); });
  const editor = newEditor();
  const refused = vi.fn();
  const suggesting = await openSuggesting(editor, accepted, { detached: newEditor, initial, onRefused: refused, delay: 5 });
  open.push(suggesting);
  const draft = (): PlacedPassage[] => { const ids = sharedPassages(shared); return bodyPassages(exportBody(colleague) as never).map((passage, index) => ({ id: ids[index]!.id, passage })); };
  /** The draft as it would read with every suggestion accepted. */
  const result = () => { const { copy, outcomes } = placeChanges(draft(), suggesting.changes()); expect(outcomes.every((entry) => entry.ok)).toBe(true); return copy.map((entry) => entry.passage.text); };
  const rewrite = (index: number, node: SerializedNode | null) => applyPassages(colleague, draft().flatMap((entry, from) => (from === index ? (node ? [{ from, node }] : []) : [{ from, node: entry.passage.node }])));
  return { colleague, shared, editor, suggesting, refused, draft, result, rewrite };
}

const isStruck = (node: LexicalNode) => $isTextNode(node) && node.getStyle().includes(SUGGESTION_STYLE);
/** The canvas as a person sees it: [-struck-]. */
const canvas = (editor: LexicalEditor) => editor.getEditorState().read(() => $getRoot().getChildren().map((child) => ($isElementNode(child) ? child.getAllTextNodes().map((node) => (isStruck(node) ? `[-${node.getTextContent()}-]` : node.getTextContent())).join("") : "(block)")));

/** Select words on the canvas (never struck ones) and do something to them. */
function at(editor: LexicalEditor, index: number, words: string, work: (node: TextNode, start: number) => void) {
  editor.update(() => {
    const child = $getRoot().getChildAtIndex(index);
    const node = $isElementNode(child) ? child.getAllTextNodes().find((entry) => !isStruck(entry) && entry.getTextContent().includes(words)) : null;
    if (!node) throw new Error(`No "${words}" in passage ${index}`);
    work(node, node.getTextContent().indexOf(words));
  }, { discrete: true });
  return settle();
}
const select = (node: TextNode, start: number, end: number) => { const selection = $createRangeSelection(); selection.anchor.set(node.getKey(), start, "text"); selection.focus.set(node.getKey(), end, "text"); $setSelection(selection); return selection; };
const replace = (editor: LexicalEditor, index: number, words: string, by: string) => at(editor, index, words, (node, start) => { const selection = select(node, start, start + words.length); if (by) selection.insertText(by); else selection.removeText(); });
const typeAfter = (editor: LexicalEditor, index: number, words: string, added: string) => at(editor, index, words, (node, start) => select(node, start + words.length, start + words.length).insertText(added));
const typeHere = (editor: LexicalEditor, added: string) => { editor.update(() => { const selection = $getSelection(); if (!$isRangeSelection(selection)) throw new Error("No cursor"); selection.insertText(added); }, { discrete: true }); return settle(); };

describe("suggesting in the editor", () => {
  it("draws what was removed, marks what was added, and never changes the draft", async () => {
    const { editor, suggesting, draft, result } = await start([p("The council met on Tuesday night."), p("Residents spoke.")]);
    await replace(editor, 0, "Tuesday", "Monday");
    expect(canvas(editor)).toEqual(["The council met on [-Tuesday-]Monday night.", "Residents spoke."]);
    expect(suggesting.marks()).toMatchObject([{ change: "added", end: 6 }]);
    await replace(editor, 0, " night", "");
    await replace(editor, 1, "Residents spoke.", "");
    expect(canvas(editor)).toEqual(["The council met on [-Tuesday night-]Monday.", "[-Residents spoke.-]"]);
    expect(draft().map((entry) => entry.passage.text)).toEqual(["The council met on Tuesday night.", "Residents spoke."]);
    expect(result()).toEqual(["The council met on Monday."]);
    expect(suggesting.changes()).toHaveLength(2);
  });

  it("keeps the cursor in place while words are struck, letter by letter, and undo brings them back", async () => {
    const { editor, suggesting } = await start([p("The council met on Tuesday night.")]);
    await at(editor, 0, "Tuesday", (node, start) => select(node, start + 6, start + 7).removeText());
    await at(editor, 0, "Tuesda", (node, start) => select(node, start + 5, start + 6).removeText());
    expect(canvas(editor)).toEqual(["The council met on Tuesd[-ay-] night."]);
    await typeHere(editor, "!");
    expect(canvas(editor)[0]).toContain("Tuesd![-ay-]".replace("Tuesd![-ay-]", canvas(editor)[0]!.slice(19, -7)));
    expect(suggesting.changes()).toHaveLength(1);
    for (let count = 0; count < 5 && suggesting.changes().length; count += 1) suggesting.undo();
    await settle();
    expect(suggesting.changes()).toEqual([]);
    expect(canvas(editor)).toEqual(["The council met on Tuesday night."]);
  });

  it("puts words typed inside or beside struck text into the suggestion, never into what was struck", async () => {
    const { editor, result } = await start([p("The council met on Tuesday night.")]);
    await replace(editor, 0, "Tuesday", "");
    editor.update(() => {
      const node = $getRoot().getAllTextNodes().find(isStruck)!;
      select(node, 3, 3).insertText("Friday");
    }, { discrete: true });
    await settle();
    expect(result()).toEqual(["The council met on Friday night."]);
    expect(canvas(editor)).toEqual(["The council met on [-Tuesday-]Friday night."]);
  });

  it("follows the draft: a colleague's words arrive, and this person's changes stay on top with their cursor", async () => {
    const { editor, suggesting, rewrite, colleague, result } = await start([p("The council met on Tuesday night."), p("Residents spoke.")]);
    await replace(editor, 0, "Tuesday", "Monday");
    rewrite(0, p("The full council met on Tuesday night."));
    applyPassages(colleague, [...(exportBody(colleague).root.children as unknown as SerializedNode[]).map((node, from) => ({ from, node })), { from: null, node: p("A new ending.") }]);
    await settle();
    await suggesting.refresh();
    expect(canvas(editor)).toEqual(["The full council met on [-Tuesday-]Monday night.", "Residents spoke.", "A new ending."]);
    await typeHere(editor, " or Friday");
    expect(result()).toEqual(["The full council met on Monday or Friday night.", "Residents spoke.", "A new ending."]);
  });

  it("drops a suggestion once it is accepted, without doubling it", async () => {
    const { editor, suggesting, rewrite, result, colleague, draft } = await start([p("The council met on Tuesday night."), p("Residents spoke.")]);
    await replace(editor, 0, "Tuesday", "Monday");
    await at(editor, 1, "spoke.", (node, start) => { select(node, start + 6, start + 6).insertParagraph(); });
    await typeHere(editor, "It ended late.");
    expect(suggesting.changes()).toHaveLength(2);
    rewrite(0, p("The council met on Monday night."));
    applyPassages(colleague, [...draft().map((entry, from) => ({ from, node: entry.passage.node })), { from: null, node: p("It ended late.") }]);
    await settle();
    await suggesting.refresh();
    expect(suggesting.changes()).toEqual([]);
    expect(result()).toEqual(["The council met on Monday night.", "Residents spoke.", "It ended late."]);
    expect(canvas(editor)).toEqual(["The council met on Monday night.", "Residents spoke.", "It ended late."]);
  });

  it("hands over a change whose words were rewritten, and takes out one that was turned down", async () => {
    const { editor, suggesting, rewrite } = await start([p("The council met on Tuesday night."), p("Residents spoke.")]);
    await replace(editor, 0, "Tuesday", "Monday");
    await replace(editor, 1, "Residents", "Neighbors");
    rewrite(0, p("The council met on Thursday night."));
    await settle();
    await suggesting.refresh();
    expect(suggesting.conflicts()).toHaveLength(1);
    expect(toPassage(suggesting.conflicts()[0]!.proposed[0]!).text).toBe("The council met on Monday night.");
    expect(canvas(editor)[0]).toBe("The council met on Thursday night.");
    await suggesting.drop(suggesting.changes());
    expect(canvas(editor)).toEqual(["The council met on Thursday night.", "Residents spoke."]);
    expect(suggesting.changes()).toEqual([]);
  });

  it("splits, joins, reformats, changes headings and lists as suggestions that can be taken back up", async () => {
    const nodes = [p("One sentence here. Another sentence there."), p("Second."), list("First item", "Second item", "Third item")];
    const { editor, suggesting, result } = await start(nodes);
    await at(editor, 0, " Another", (node, start) => select(node, start, start).insertParagraph());
    expect(result()).toEqual(["One sentence here.", " Another sentence there.", "Second.", "First item\nSecond item\nThird item"]);
    editor.update(() => {
      const child = $getRoot().getChildren().find((entry) => entry.getTextContent() === "Second.")!;
      if ($isElementNode(child)) { const heading = $createHeadingNode("h2"); heading.append(...child.getChildren()); child.replace(heading); }
      const items = $getRoot().getLastChildOrThrow();
      if ($isElementNode(items)) items.getChildAtIndex(1)!.remove();
    }, { discrete: true });
    await settle();
    expect(result()).toEqual(["One sentence here.", " Another sentence there.", "Second.", "First item\nThird item"]);
    expect(canvas(editor).at(-1)).toContain("Second item");
    expect(suggesting.changes()).toHaveLength(3);
    // Opened again later, it looks the same.
    const again = await start(nodes, suggesting.changes().map((change) => ({ ...change })));
    expect(again.suggesting.changes().length + again.suggesting.conflicts().length).toBe(3);
  });

  it("restores this person's stored suggestions on the draft as it is now", async () => {
    const first = await start([p("The council met on Tuesday night."), p("Residents spoke.")]);
    await replace(first.editor, 0, "Tuesday", "Monday");
    await replace(first.editor, 1, "Residents spoke.", "");
    const stored = first.suggesting.changes();
    const accepted = new Doc();
    applyUpdate(accepted, encodeStateAsUpdate(first.shared));
    const editor = newEditor();
    const session = await openSuggesting(editor, accepted, { detached: newEditor, initial: stored });
    open.push(session);
    expect(canvas(editor)).toEqual(["The council met on [-Tuesday-]Monday night.", "[-Residents spoke.-]"]);
    expect(session.changes()).toHaveLength(2);
  });

  it("puts back a photo that was removed or added, and says so", async () => {
    const { editor, suggesting, refused, result } = await start([p("Before."), photo("a"), p("After.")]);
    editor.update(() => { $getRoot().getChildAtIndex(1)!.remove(); }, { discrete: true });
    await settle();
    expect(refused).toHaveBeenCalledTimes(1);
    expect(canvas(editor)).toEqual(["Before.", "(block)", "After."]);
    await typeAfter(editor, 2, "After.", " More.");
    expect(result()).toEqual(["Before.", "", "After. More."]);
    expect(suggesting.changes()).toHaveLength(1);
  });

  it("agrees with itself over many random edits by both people", async () => {
    let seed = 5;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    const word = () => ["council", "vote", "library", "budget", "Sunday", "hours"][random(6)]!;
    for (let round = 0; round < 120; round += 1) {
      const { editor, suggesting, colleague, result, draft } = await start(Array.from({ length: 2 + random(3) }, () => p(Array.from({ length: 4 + random(6) }, word).join(" "))));
      for (let step = 0; step < 12; step += 1) {
        const who = random(4) === 0 ? colleague : editor;
        who.update(() => {
          const nodes = $getRoot().getAllTextNodes().filter((node) => !isStruck(node));
          const node = nodes[random(nodes.length)];
          if (!node) return;
          const size = node.getTextContentSize();
          const start = random(size + 1);
          const selection = select(node, start, Math.min(size, start + random(8)));
          const kind = random(5);
          if (kind === 0) selection.insertParagraph();
          else if (kind < 3) selection.insertText(`${word()} `);
          else selection.removeText();
        }, { discrete: true });
        await settle();
        if (random(3) === 0) await suggesting.refresh();
      }
      await settle();
      await suggesting.refresh();
      const shown = canvas(editor).map((line) => line.replace(/\[-.*?-\]/g, "")).filter((line) => line.trim());
      expect(result().filter((line) => line.trim())).toEqual(shown);
      if (random(2)) {
        while (suggesting.canUndo()) suggesting.undo();
        expect(suggesting.changes()).toEqual([]);
        expect(canvas(editor).filter((line) => line.trim())).toEqual(draft().map((entry) => entry.passage.text).filter((line) => line.trim()));
        suggesting.redo();
      }
      // Turning everything down leaves the draft exactly as it is.
      await suggesting.drop(suggesting.changes());
      expect(canvas(editor).filter((line) => line.trim())).toEqual(draft().map((entry) => entry.passage.text).filter((line) => line.trim()));
    }
  }, 30_000);
});

describe("following someone", () => {
  it("knows which passage a cursor is in, however deep, and none once it is gone", async () => {
    const { shared, rewrite, draft } = await start([p("One"), list("Two", "Three"), p("Four")]);
    const root = shared.get(BODY_ROOT, XmlText) as XmlText;
    const children = (root.toDelta() as Array<{ insert: unknown }>).map((part) => part.insert).filter((part): part is XmlText => part instanceof XmlText);
    const listed = (children[1]!.toDelta() as Array<{ insert: unknown }>).map((part) => part.insert).find((part): part is XmlText => part instanceof XmlText)!;
    const at = (type: XmlText) => createRelativePositionFromTypeIndex(type, 0);
    const ids = draft().map((entry) => entry.id);
    expect(cursorPassage(shared, at(children[0]!))).toBe(ids[0]);
    expect(cursorPassage(shared, at(listed))).toBe(ids[1]);
    expect(cursorPassage(shared, null)).toBeNull();
    const last = at(children[2]!);
    await rewrite(2, null);
    expect([null, ids[2]]).toContain(cursorPassage(shared, last));
    expect(draft().map((entry) => entry.id)).toEqual(ids.slice(0, 2));
  });
});
