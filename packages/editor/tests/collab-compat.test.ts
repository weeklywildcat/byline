/**
 * Phase 0 compatibility proof (docs/adr/0001-collaborative-editing.md): Byline's
 * actual Payload Lexical nodes (blocks, inline blocks, links, headings, lists)
 * synchronized through @lexical/yjs and Yjs 13, headless, with every custom
 * article block in the fixture story.
 */
import { createHeadlessEditor } from "@payloadcms/richtext-lexical/lexical/headless";
import { $createParagraphNode, $createTextNode, $getRoot, $isElementNode, $isTextNode, type LexicalEditor, type LexicalNode, type TextNode } from "@payloadcms/richtext-lexical/lexical";
import { HeadingNode, QuoteNode } from "@payloadcms/richtext-lexical/lexical/rich-text";
import { ListItemNode, ListNode } from "@payloadcms/richtext-lexical/lexical/list";
import { AutoLinkNode, LinkNode, ServerBlockNode, ServerInlineBlockNode } from "@payloadcms/richtext-lexical";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { describe, expect, it } from "vitest";
import { FIXTURE_ARTICLE_BODY, FIXTURE_INTERACTIVE_KEY, FIXTURE_MEDIA, FIXTURE_REFERENCES, FIXTURE_TRACKER_KEY } from "@byline/article-body/fixtures";
import { bindEditor, exportBody, seedEditor, type CollabSession } from "../src/collab/binding";
import { isFieldNode } from "../src/collab/block-state";
import { normalizePayloadArticleBody } from "../src/normalize";
import { lexicalFromArticleBody } from "./lexical-fixture";

const NODES = [HeadingNode, QuoteNode, ListNode, ListItemNode, LinkNode, AutoLinkNode, ServerBlockNode, ServerInlineBlockNode];
const newEditor = () => createHeadlessEditor({ nodes: NODES, onError: (error) => { throw error; } });

type Peer = { editor: LexicalEditor; doc: Doc; session: CollabSession };

function peer(): Peer {
  const editor = newEditor();
  const doc = new Doc();
  const session = bindEditor(editor, doc);
  return { editor, doc, session };
}

/** Two documents on a network that can be paused, so edits made "at the same time" really are concurrent. */
function network(...peers: Peer[]) {
  let online = true;
  const queue: Array<{ to: Doc; update: Uint8Array }> = [];
  for (const from of peers) {
    from.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === "network") return;
      for (const to of peers) {
        if (to === from) continue;
        if (online) applyUpdate(to.doc, update, "network");
        else queue.push({ to: to.doc, update });
      }
    });
  }
  return {
    pause: () => { online = false; },
    resume: () => {
      online = true;
      for (const { to, update } of queue.splice(0)) applyUpdate(to, update, "network");
    }
  };
}

/**
 * A local edit, committed at once. Like a keystroke, it must not share a
 * commit with a remote change still pending in the same task: Lexical would
 * tag the batch as remote and never send the local part (see the ADR), so
 * tests let remote changes settle first, as a browser's event loop does.
 */
const edit = (editor: LexicalEditor, fn: () => void) => editor.update(fn, { discrete: true });
const read = <T>(editor: LexicalEditor, fn: () => T): T => editor.getEditorState().read(fn);
const textOf = (editor: LexicalEditor) => read(editor, () => $getRoot().getChildren().map((node) => node.getTextContent()));
const blocks = (editor: LexicalEditor) => read(editor, () => {
  const found: Array<Record<string, unknown>> = [];
  const visit = (node: LexicalNode) => {
    if (isFieldNode(node)) found.push(node.getFields() as Record<string, unknown>);
    if ($isElementNode(node)) node.getChildren().forEach(visit);
  };
  visit($getRoot());
  return found;
});
const firstText = (index: number): TextNode => {
  const child = $getRoot().getChildAtIndex(index);
  const text = $isElementNode(child) ? child.getFirstDescendant() : null;
  if (!$isTextNode(text)) throw new Error(`No text at ${index}`);
  return text;
};
const media = (id: string | number) => FIXTURE_MEDIA[String(id)] ?? null;
const references = { dataProject: (id: string | number) => (String(id) === "1" ? { id } : null), story: (id: string | number) => FIXTURE_REFERENCES.stories?.[String(id)] ?? null, event: (id: string | number) => FIXTURE_REFERENCES.events?.[String(id)] ?? null, interactive: (key: string) => key === FIXTURE_INTERACTIVE_KEY, tracker: (key: string) => key === FIXTURE_TRACKER_KEY };
/** Remote changes reach Lexical in an update that commits on a microtask, as in a browser. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const STORED = lexicalFromArticleBody(FIXTURE_ARTICLE_BODY) as never;

async function seeded(): Promise<[Peer, Peer]> {
  const a = peer();
  seedEditor(a.session, a.editor, STORED);
  const b = peer();
  applyUpdate(b.doc, encodeStateAsUpdate(a.doc), "network");
  network(a, b);
  await settle();
  return [a, b];
}

describe("Payload's nodes under @lexical/yjs", () => {
  it("constructs every node type without arguments (scripts/patch-payload-lexical.mjs)", async () => {
    for (const klass of [ServerBlockNode, ServerInlineBlockNode, LinkNode, AutoLinkNode]) {
      expect(() => newEditor().update(() => new (klass as unknown as new () => LexicalNode)(), { discrete: true })).not.toThrow();
    }
  });

  it("round-trips every custom article block exactly through a shared document", async () => {
    const [a, b] = await seeded();
    const original = normalizePayloadArticleBody(STORED, { media, references });
    expect(original.issues).toEqual([]);
    for (const editor of [a.editor, b.editor]) {
      const json = exportBody(editor);
      expect(JSON.stringify(json)).not.toContain('"$"');
      expect(normalizePayloadArticleBody(json as never, { media, references })).toEqual(original);
    }
    expect(blocks(b.editor)).toEqual(blocks(a.editor));
    expect(blocks(a.editor).length).toBeGreaterThan(5);
  });

  it("survives a restart: the persisted document rebuilds the same body", async () => {
    const [a] = await seeded();
    const restored = peer();
    applyUpdate(restored.doc, encodeStateAsUpdate(a.doc), "network");
    await settle();
    expect(exportBody(restored.editor)).toEqual(exportBody(a.editor));
  });

  it("seeds a document only once", async () => {
    const [a] = await seeded();
    expect(() => seedEditor(a.session, a.editor, STORED)).toThrow(/seeded once/);
  });
});

describe("concurrent writing", () => {
  it("merges edits to different paragraphs", async () => {
    const [a, b] = await seeded();
    const before = textOf(a.editor);
    const paragraphs = before.map((text, index) => [text, index] as const).filter(([text]) => text.length > 20).map(([, index]) => index);
    const [first, second] = paragraphs as [number, number];
    edit(a.editor, () => firstText(first).spliceText(0, 0, "Alpha: ", true));
    await settle();
    edit(b.editor, () => firstText(second).spliceText(0, 0, "Beta: ", true));
    await settle();
    expect(textOf(a.editor)).toEqual(textOf(b.editor));
    expect(textOf(a.editor)[first]).toMatch(/^Alpha: /);
    expect(textOf(a.editor)[second]).toMatch(/^Beta: /);
  });

  it("keeps both people's words when they type in the same paragraph at the same time", async () => {
    const a = peer();
    seedEditor(a.session, a.editor, { root: { children: [{ type: "paragraph", version: 1, children: [{ type: "text", version: 1, text: "The council met on Tuesday.", format: 0, detail: 0, mode: "normal", style: "" }] }] } } as never);
    const b = peer();
    applyUpdate(b.doc, encodeStateAsUpdate(a.doc));
    await settle();
    const net = network(a, b);
    net.pause();
    edit(a.editor, () => firstText(0).spliceText(4, 0, "school ", true));
    edit(b.editor, () => { const text = firstText(0); text.spliceText(text.getTextContentSize() - 1, 0, " night", true); });
    net.resume();
    await settle();
    expect(textOf(a.editor)).toEqual(textOf(b.editor));
    expect(textOf(a.editor)[0]).toBe("The school council met on Tuesday night.");
  });

  it("merges three writers", async () => {
    const a = peer();
    seedEditor(a.session, a.editor, { root: { children: ["One.", "Two.", "Three."].map((text) => ({ type: "paragraph", version: 1, children: [{ type: "text", version: 1, text, format: 0, detail: 0, mode: "normal", style: "" }] })) } } as never);
    const b = peer();
    const c = peer();
    for (const p of [b, c]) applyUpdate(p.doc, encodeStateAsUpdate(a.doc));
    await settle();
    const net = network(a, b, c);
    net.pause();
    edit(a.editor, () => firstText(0).spliceText(3, 0, " A", true));
    edit(b.editor, () => firstText(1).spliceText(3, 0, " B", true));
    edit(c.editor, () => firstText(2).spliceText(5, 0, " C", true));
    net.resume();
    await settle();
    for (const p of [a, b, c]) expect(textOf(p.editor)).toEqual(["One A.", "Two B.", "Three C."]);
  });

  it("keeps formatting and Unicode intact", async () => {
    const [a, b] = await seeded();
    edit(a.editor, () => {
      const paragraph = $createParagraphNode();
      const bold = $createTextNode("Señora Ñúñez — “quoted” 👩🏽‍🏫 ");
      bold.setFormat("bold");
      paragraph.append(bold, $createTextNode("日本語のテキスト"));
      $getRoot().append(paragraph);
    });
    await settle();
    const last = (editor: LexicalEditor) => (exportBody(editor).root.children.at(-1) as unknown as { children: Array<{ text: string; format: number }> }).children;
    expect(last(b.editor)).toEqual(last(a.editor));
    expect(last(b.editor)[0]).toMatchObject({ text: "Señora Ñúñez — “quoted” 👩🏽‍🏫 ", format: 1 });
    expect(last(b.editor)[1]!.text).toBe("日本語のテキスト");
  });
});

describe("blocks", () => {
  const photoIndex = (editor: LexicalEditor) => read(editor, () => $getRoot().getChildren().findIndex((node) => isFieldNode(node) && (node.getFields() as { blockType?: string }).blockType === "photo"));
  const setPhoto = (editor: LexicalEditor, patch: Record<string, unknown>) => edit(editor, () => {
    const node = $getRoot().getChildAtIndex(photoIndex(editor));
    if (!isFieldNode(node)) throw new Error("no photo");
    node.setFields({ ...node.getFields(), ...patch }, true);
  });
  const photo = (editor: LexicalEditor) => blocks(editor).find((fields) => fields.blockType === "photo")!;

  it("keeps both collaborators' changes to different fields of one block", async () => {
    const a = peer();
    seedEditor(a.session, a.editor, STORED);
    const b = peer();
    applyUpdate(b.doc, encodeStateAsUpdate(a.doc));
    await settle();
    const net = network(a, b);
    net.pause();
    setPhoto(a.editor, { caption: "A new caption from Alex." });
    setPhoto(b.editor, { placement: "wide", altOverride: "Students at the board meeting" });
    net.resume();
    await settle();
    expect(photo(a.editor)).toEqual(photo(b.editor));
    expect(photo(a.editor)).toMatchObject({ caption: "A new caption from Alex.", placement: "wide", altOverride: "Students at the board meeting" });
  });

  it("delivers a remote block insertion with all of its fields at once", async () => {
    const [a, b] = await seeded();
    let rendered: Array<Record<string, unknown> | undefined> = [];
    const stop = b.editor.registerUpdateListener(({ editorState }) => {
      rendered = editorState.read(() => $getRoot().getChildren().filter(isFieldNode).map((node) => node.getFields()));
    });
    edit(a.editor, () => {
      const node = new ServerBlockNode({ fields: { id: "new-quote", blockType: "pullQuote", blockName: "", text: "We will rebuild.", attribution: "Principal" } as never });
      $getRoot().getChildAtIndex(0)!.insertAfter(node);
    });
    await settle();
    stop();
    expect(rendered.every((fields) => fields && typeof fields.blockType === "string")).toBe(true);
    expect(blocks(b.editor).find((fields) => fields.id === "new-quote")).toMatchObject({ text: "We will rebuild.", attribution: "Principal" });
  });
});

describe("undo", () => {
  it("undoes only the person's own changes", async () => {
    const a = peer();
    seedEditor(a.session, a.editor, { root: { children: ["First.", "Second."].map((text) => ({ type: "paragraph", version: 1, children: [{ type: "text", version: 1, text, format: 0, detail: 0, mode: "normal", style: "" }] })) } } as never);
    const b = peer();
    applyUpdate(b.doc, encodeStateAsUpdate(a.doc));
    network(a, b);
    await settle();
    const undo = a.session.undoManager();
    edit(a.editor, () => firstText(0).spliceText(5, 0, " (Alex)", true));
    undo.stopCapturing();
    await settle();
    edit(b.editor, () => firstText(1).spliceText(6, 0, " (Bo)", true));
    await settle();
    undo.undo();
    await settle();
    expect(textOf(a.editor)).toEqual(["First.", "Second (Bo)."]);
    expect(textOf(b.editor)).toEqual(["First.", "Second (Bo)."]);
    undo.redo();
    await settle();
    expect(textOf(b.editor)).toEqual(["First (Alex).", "Second (Bo)."]);
  });

  it("undoes a block field edit without touching a collaborator's edit to the same block", async () => {
    const a = peer();
    seedEditor(a.session, a.editor, STORED);
    const b = peer();
    applyUpdate(b.doc, encodeStateAsUpdate(a.doc));
    network(a, b);
    await settle();
    const index = read(a.editor, () => $getRoot().getChildren().findIndex((node) => isFieldNode(node) && (node.getFields() as { blockType?: string }).blockType === "photo"));
    const set = (editor: LexicalEditor, patch: Record<string, unknown>) => edit(editor, () => {
      const node = $getRoot().getChildAtIndex(index);
      if (isFieldNode(node)) node.setFields({ ...node.getFields(), ...patch }, true);
    });
    const undo = a.session.undoManager();
    set(a.editor, { caption: "Alex's caption" });
    undo.stopCapturing();
    await settle();
    set(b.editor, { placement: "full" });
    await settle();
    undo.undo();
    await settle();
    const fields = blocks(b.editor).find((entry) => entry.blockType === "photo")!;
    expect(fields.placement).toBe("full");
    expect(fields.caption).not.toBe("Alex's caption");
    expect(blocks(a.editor).find((entry) => entry.blockType === "photo")).toEqual(fields);
  });
});
