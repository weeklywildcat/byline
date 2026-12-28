import { createHeadlessEditor } from "@payloadcms/richtext-lexical/lexical/headless";
import { $getRoot, $isElementNode, $isTextNode, type LexicalEditor } from "@payloadcms/richtext-lexical/lexical";
import { HeadingNode, QuoteNode } from "@payloadcms/richtext-lexical/lexical/rich-text";
import { ListItemNode, ListNode } from "@payloadcms/richtext-lexical/lexical/list";
import { AutoLinkNode, LinkNode, ServerBlockNode, ServerInlineBlockNode } from "@payloadcms/richtext-lexical";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { describe, expect, it } from "vitest";
import { applyPassages, bindEditor, exportBody, privilegedFingerprint, seedEditor, sharedPassages, type TargetPassage } from "../src/collab";
import { alignPassages, bodyPassages, toPassage, withTokens, plainPassage, type SerializedNode } from "../src/passages";

const text = (value: string, format = 0) => ({ type: "text", version: 1, text: value, format, detail: 0, mode: "normal", style: "" });
const p = (...children: Array<string | SerializedNode>): SerializedNode => ({ type: "paragraph", version: 1, direction: null, format: "", indent: 0, textFormat: 0, textStyle: "", children: children.map((child) => (typeof child === "string" ? text(child) : child)) });
const heading = (value: string, tag = "h2"): SerializedNode => ({ type: "heading", version: 1, direction: null, format: "", indent: 0, tag, children: [text(value)] });
const item = (value: number, value_: string): SerializedNode => ({ type: "listitem", version: 1, direction: null, format: "", indent: 0, value, children: [text(value_)] });
const list = (...items: string[]): SerializedNode => ({ type: "list", version: 1, direction: null, format: "", indent: 0, listType: "bullet", start: 1, tag: "ul", children: items.map((entry, index) => item(index + 1, entry)) });
const photo = (id: string, fields: Record<string, unknown> = {}): SerializedNode => ({ type: "block", version: 2, format: "", fields: { id, blockType: "photo", blockName: "", ...fields } });

const NODES = [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode, ServerBlockNode, ServerInlineBlockNode];
const newEditor = () => createHeadlessEditor({ nodes: NODES, onError: (error) => { throw error; } });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function peer(from?: Doc) {
  const editor = newEditor();
  const doc = new Doc();
  const session = bindEditor(editor, doc);
  if (from) applyUpdate(doc, encodeStateAsUpdate(from), "network");
  return { editor, doc, session };
}
async function start(...nodes: SerializedNode[]) {
  const a = peer();
  seedEditor(a.session, a.editor, { root: { type: "root", version: 1, children: nodes } } as never);
  const b = peer(a.doc);
  await settle();
  return { a, b };
}
const texts = (editor: LexicalEditor) => bodyPassages(exportBody(editor) as never).map((entry) => entry.text);
const type = (editor: LexicalEditor, index: number, at: number, value: string) => editor.update(() => {
  const child = $getRoot().getChildAtIndex(index);
  const node = $isElementNode(child) ? child.getFirstDescendant() : null;
  if (!$isTextNode(node)) throw new Error("No text");
  node.spliceText(at, 0, value);
}, { discrete: true });
const target = (doc: SerializedNode[], change: (list: TargetPassage[]) => TargetPassage[]) => change(doc.map((node, from) => ({ from, node })));

describe("changing a shared document from the server", () => {
  it("edits words in place: the passage keeps its id, and a colleague typing in it at the same moment loses nothing", async () => {
    const nodes = [p("The council met on Tuesday night."), p("Residents spoke.")];
    const { a, b } = await start(...nodes);
    const ids = sharedPassages(a.doc).map((entry) => entry.id);
    applyPassages(a.editor, target(nodes, ([one, two]) => [{ ...one!, node: p("The council met on Monday night.") }, two!]));
    type(b.editor, 0, 33, " It was late.");
    const [fromA, fromB] = [encodeStateAsUpdate(a.doc), encodeStateAsUpdate(b.doc)];
    applyUpdate(a.doc, fromB, "network");
    applyUpdate(b.doc, fromA, "network");
    await settle();
    expect(texts(a.editor)).toEqual(texts(b.editor));
    expect(texts(a.editor)[0]).toBe("The council met on Monday night. It was late.");
    expect(sharedPassages(a.doc).map((entry) => entry.id)).toEqual(ids);
  });

  it("keeps a colleague's words when the change they collide with splits the text into formatted runs", async () => {
    const nodes = [p("The council met on Tuesday night.")];
    const { a, b } = await start(...nodes);
    applyPassages(a.editor, target(nodes, ([one]) => [{ ...one!, node: p("The council met on ", text("Monday", 1), " night.") }]));
    type(b.editor, 0, 33, " It was late.");
    const [fromA, fromB] = [encodeStateAsUpdate(a.doc), encodeStateAsUpdate(b.doc)];
    applyUpdate(a.doc, fromB, "network");
    applyUpdate(b.doc, fromA, "network");
    await settle();
    expect(texts(a.editor)).toEqual(texts(b.editor));
    expect(texts(a.editor)[0]).toContain("It was late.");
    expect(texts(a.editor)[0]).toContain("Monday");
  });

  it("adds, removes and reshapes passages, lists and block fields, and leaves the rest alone", async () => {
    const nodes = [p("One."), list("Milk", "Eggs"), photo("a", { media: 1, caption: "Old" }), p("Four."), heading("Five")];
    const { a, b } = await start(...nodes);
    const ids = sharedPassages(a.doc).map((entry) => entry.id);
    const next: TargetPassage[] = [
      { from: null, node: p("Zero.") }, { from: 0, node: heading("One.") }, { from: 1, node: list("Milk", "Oat milk", "Eggs") },
      { from: 2, node: photo("a", { media: 1, caption: "New" }) }, { from: 4, node: heading("Five", "h3") }, { from: null, node: p("Six.") }
    ];
    applyPassages(a.editor, next);
    applyUpdate(b.doc, encodeStateAsUpdate(a.doc), "network");
    await settle();
    expect(bodyPassages(exportBody(b.editor) as never).map((entry) => entry.key)).toEqual(next.map((entry) => toPassage(entry.node).key));
    const after = sharedPassages(a.doc).map((entry) => entry.id);
    expect([after[2], after[3], after[4]]).toEqual([ids[1], ids[2], ids[4]]);
  });

  it("reaches any target exactly, and both copies agree", async () => {
    let seed = 11;
    const random = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return (seed >>> 12) % n; };
    const word = () => ["council", "vote", "library", "budget 😀", "Sunday", "the", "a", "."][random(8)]!;
    const sentence = () => p(Array.from({ length: 2 + random(6) }, word).join(" "), text(` ${word()}`, random(3)));
    for (let round = 0; round < 120; round += 1) {
      const nodes = Array.from({ length: 1 + random(5) }, () => (random(5) === 0 ? list(word(), word()) : sentence()));
      const { a, b } = await start(...nodes);
      const next = [...nodes];
      for (let count = 1 + random(4); count > 0; count -= 1) {
        const at = random(next.length + 1);
        if (at === next.length || random(4) === 0) next.splice(at, 0, sentence());
        else if (random(4) === 0 && next.length > 1) next.splice(at, 1);
        else {
          const passage = toPassage(next[at]!);
          const tokens = [...passage.tokens];
          tokens.splice(1 + random(Math.max(1, tokens.length - 1)), random(3), ...plainPassage(` ${word()}`).tokens.map((token) => ({ ...token, format: random(2) })));
          next[at] = withTokens(passage, tokens).node;
        }
      }
      const pairs = new Map(alignPassages(nodes.map(toPassage), next.map(toPassage)).map(([x, y]) => [y, x]));
      applyPassages(a.editor, next.map((node, index) => ({ from: pairs.get(index) ?? null, node })));
      applyUpdate(b.doc, encodeStateAsUpdate(a.doc), "network");
      await settle();
      expect(exportBody(b.editor)).toEqual(exportBody(a.editor));
    }
  });

  it("knows an editor-only block changed from one that only moved", async () => {
    const note = (value: string): SerializedNode => ({ type: "block", version: 2, format: "", fields: { id: "n", blockType: "editorsNote", blockName: "", text: value } });
    const nodes = [p("One."), note("Checked.")];
    const { a } = await start(...nodes);
    const before = privilegedFingerprint(a.doc);
    applyPassages(a.editor, [{ from: null, node: p("Zero.") }, { from: 0, node: nodes[0]! }, { from: 1, node: nodes[1]! }]);
    expect(privilegedFingerprint(a.doc)).toBe(before);
    applyPassages(a.editor, [{ from: 0, node: p("Zero.") }, { from: 1, node: nodes[0]! }, { from: 2, node: note("Changed.") }]);
    expect(privilegedFingerprint(a.doc)).not.toBe(before);
  });
});
