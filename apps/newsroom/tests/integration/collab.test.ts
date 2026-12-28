import { $createParagraphNode, $createTextNode, $getRoot, $parseSerializedNode, type ElementNode, type TextNode } from "@payloadcms/richtext-lexical/lexical";
import { bindEditor } from "@byline/editor/collab";
import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as encoding from "lib0/encoding";
import { WebSocket } from "ws";
import { eq, sql } from "drizzle-orm";
import { applyUpdate, Doc, encodeStateAsUpdate, encodeStateVector } from "yjs";
import { connectStory, type StoryConnection } from "../../src/collab/client";
import { COLLAB_PATH } from "../../src/collab/config";
import { activeDocument, appendUpdate, collabDb, collabDocuments } from "../../src/collab/db";
import { storyEditor } from "../../src/collab/document";
import { CLOSE } from "../../src/collab/protocol";
import { CollabServer } from "../../src/collab/server";
import { collabSession, saveCollaborativeDraft, setCollaboration } from "../../src/collab/session";
import { saveWritingTogether, writingTogether } from "../../src/collab/settings";
import { screenContext } from "../../src/newsroom/screen-models";
import { restoreStoryVersion, storyVersions } from "../../src/newsroom/story-history";
import type { Story, User } from "../../src/payload-types";

const ORIGIN = "http://localhost:3010";
let payload: Payload;
let server: CollabServer;
let port: number;
const accounts: Record<string, User> = {};
const cookies: Record<string, string> = {};
const open: Array<{ conn: StoryConnection; dispose(): void }> = [];

const paragraph = (text: string) => ({ type: "paragraph", version: 1, direction: "ltr", format: "", indent: 0, textFormat: 0, textStyle: "", children: [{ type: "text", version: 1, text, format: 0, detail: 0, mode: "normal", style: "" }] });
const body = (...texts: string[]) => ({ root: { type: "root", version: 1, direction: "ltr", format: "", indent: 0, children: texts.map(paragraph) } });

async function until(check: () => boolean | Promise<boolean>, timeout = 8000) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > timeout) throw new Error("Timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function socketFor(cookie: string | null, origin = ORIGIN) {
  return class extends WebSocket {
    constructor(url: string, protocols?: string | string[]) {
      super(url, protocols, { headers: { ...(cookie ? { cookie } : {}), origin } });
    }
  } as unknown as typeof globalThis.WebSocket;
}

function ctxFor(who: string) {
  return createLocalReq({ user: accounts[who] as never }, payload).then((req) => screenContext(req, "UTC"));
}

/** A browser: a Y.Doc, a headless Story editor bound to it, and the same connection code the Story screen uses. */
function browser(who: string | null, storyId: number, generation: string, origin = ORIGIN) {
  const doc = new Doc();
  const editor = storyEditor(payload);
  const session = bindEditor(editor, doc);
  const conn = connectStory({ url: `ws://127.0.0.1:${port}${COLLAB_PATH}`, storyId, generation, doc, WebSocketPolyfill: socketFor(who ? cookies[who]! : null, origin) });
  conn.start();
  const handle = { doc, editor, conn, text: () => editor.getEditorState().read(() => $getRoot().getTextContent()), dispose: () => { conn.destroy(); session.dispose(); doc.destroy(); } };
  open.push(handle);
  return handle;
}

function append(editor: ReturnType<typeof storyEditor>, text: string) {
  editor.update(() => {
    const p = $createParagraphNode();
    p.append($createTextNode(text));
    $getRoot().append(p);
  }, { discrete: true });
}

function typeInto(editor: ReturnType<typeof storyEditor>, index: number, text: string) {
  editor.update(() => {
    ($getRoot().getChildAtIndex(index) as ElementNode).append($createTextNode(text));
  }, { discrete: true });
}

async function newStory(who: string, ...texts: string[]) {
  const story = await payload.create({ collection: "stories", draft: true, data: { headline: "Council meets", body: body(...texts) } as never, user: accounts[who], overrideAccess: false });
  return story.id as number;
}

async function draft(storyId: number) {
  return await payload.findByID({ collection: "stories", id: storyId, draft: true, depth: 0, overrideAccess: true }) as Story;
}

const bodyText = (story: Story) => JSON.stringify(story.body);

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname += "_collab";
  process.env.DATABASE_URL = url.toString();
  process.env.BYLINE_COLLABORATION = "on";
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  for (const [name, role] of [["Editor", "editor"], ["Writer", "staff"], ["Second", "staff"], ["Outsider", "staff"]] as const) {
    const user = await payload.create({ collection: "users", data: { name, role, enabled: true, email: `${name.toLowerCase()}@example.test`, password: "local-fixture-password" } });
    accounts[name] = { ...user, collection: "users" } as User;
    const { token } = await payload.login({ collection: "users", data: { email: `${name.toLowerCase()}@example.test`, password: "local-fixture-password" } });
    cookies[name] = `${payload.config.cookiePrefix}-token=${token}`;
  }
  server = new CollabServer({ payload, port: 0, host: "127.0.0.1", origins: new Set([ORIGIN]) });
  port = await server.start();
});

afterAll(async () => {
  for (const handle of open) handle.dispose();
  await server?.stop();
  delete process.env.BYLINE_COLLABORATION;
  await payload?.db?.destroy?.();
});

describe("collaborative writing server", () => {
  it("seeds a shared draft once, syncs two writers and acknowledges only stored changes", async () => {
    const storyId = await newStory("Writer", "The council met on Tuesday.");
    const [first, again] = await Promise.all([collabSession(await ctxFor("Writer"), storyId), collabSession(await ctxFor("Editor"), storyId)]);
    expect(first.enabled && again.enabled).toBe(true);
    if (!first.enabled || !again.enabled) return;
    expect(again.documentId).toBe(first.documentId);
    expect(first.role).toBe("write");

    const a = browser("Writer", storyId, first.generation);
    const b = browser("Editor", storyId, first.generation);
    await until(() => a.conn.status().state === "saved" && b.conn.status().state === "saved");
    expect(a.text()).toContain("The council met on Tuesday.");
    expect(a.conn.session()).toMatchObject({ role: "write", documentId: first.documentId, generation: first.generation });

    typeInto(a.editor, 0, " It voted 5-2.");
    append(b.editor, "Residents spoke for an hour.");
    await Promise.all([a.conn.whenSaved(), b.conn.whenSaved()]);
    await until(() => a.text() === b.text() && a.text().includes("It voted 5-2.") && a.text().includes("Residents spoke"));

    // Acknowledged means stored: both writers' changes are rows in PostgreSQL.
    const row = (await activeDocument(await collabDb(payload), storyId))!;
    expect(row.lastSeq).toBeGreaterThanOrEqual(2);
    // A colleague with no part in the story gets no socket.
    const colleague = browser("Second", storyId, first.generation);
    await until(() => colleague.conn.status().state === "closed");
    expect(colleague.conn.status()).toMatchObject({ code: CLOSE.forbidden });
  });

  it("shares cursors: a browser's echo of someone else's cursor is ignored, never trusted or punished", async () => {
    const storyId = await newStory("Writer", "Cursor test.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not shared");
    const a = browser("Writer", storyId, session.generation);
    const b = browser("Editor", storyId, session.generation);
    await until(() => a.conn.status().state === "saved" && b.conn.status().state === "saved");
    a.conn.provider.awareness.setLocalState({ name: "Writer", color: "#123456", awarenessData: {} });
    b.conn.provider.awareness.setLocalState({ name: "Editor", color: "#654321", awarenessData: {} });
    // y-websocket re-sends what it hears, so each browser echoes the other's cursor back to the server.
    const stamped = (on: typeof a, id: number) => on.conn.provider.awareness.getStates().get(id)?.awarenessData as { userId?: number } | undefined;
    await until(() => stamped(a, b.doc.clientID)?.userId === accounts.Editor!.id && stamped(b, a.doc.clientID)?.userId === accounts.Writer!.id);

    // A cursor update for someone else's client, newer than the room's, is dropped: nobody can move or rename another person.
    const claimed = a.conn.provider.awareness.meta.get(a.doc.clientID)!.clock;
    const update = encoding.createEncoder();
    encoding.writeVarUint(update, 1);
    encoding.writeVarUint(update, a.doc.clientID);
    encoding.writeVarUint(update, claimed + 5);
    encoding.writeVarString(update, JSON.stringify({ name: "Spoof", color: "#000000" }));
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, 1);
    encoding.writeVarUint8Array(message, encoding.toUint8Array(update));
    b.conn.provider.ws!.send(encoding.toUint8Array(message));
    const observer = browser("Editor", storyId, session.generation);
    await until(() => observer.conn.status().state === "saved" && observer.conn.provider.awareness.getStates().has(a.doc.clientID));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(observer.conn.provider.awareness.getStates().get(a.doc.clientID)?.name).toBe("Writer");
    expect(a.conn.status().state).toBe("saved");
    expect(b.conn.status().state).toBe("saved");
  });

  it("checkpoints into a Payload draft attributed to everyone who wrote, and to nobody who only read", async () => {
    const storyId = await newStory("Writer", "Opening line.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    const b = browser("Editor", storyId, session.generation);
    await until(() => a.conn.status().state === "saved" && b.conn.status().state === "saved");
    typeInto(a.editor, 0, " Added by the writer.");
    await a.conn.whenSaved();
    await until(() => b.text().includes("Added by the writer."));

    const result = await saveCollaborativeDraft(await ctxFor("Editor"), storyId);
    expect(result.version).toBeTypeOf("number");
    const saved = await draft(storyId);
    expect(bodyText(saved)).toContain("Added by the writer.");
    expect(saved.versionContributors).toEqual([accounts.Writer!.id]);
    expect(saved.versionActor).toBe(accounts.Writer!.id);
    // Nothing new: a second fence makes no new version.
    expect((await saveCollaborativeDraft(await ctxFor("Writer"), storyId)).version).toBe(result.version);
  });

  it("keeps shared content when a person saves the Story form, and refuses an integration's content edit", async () => {
    const storyId = await newStory("Writer", "Shared text.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    typeInto(a.editor, 0, " Written together.");
    await a.conn.whenSaved();

    // A form save carrying a stale body: the update is fenced first, and the shared body wins.
    await payload.update({ collection: "stories", id: storyId, draft: true, data: { body: body("Stale body from a form.") } as never, user: accounts.Writer, overrideAccess: false });
    const saved = await draft(storyId);
    expect(bodyText(saved)).toContain("Written together.");
    expect(bodyText(saved)).not.toContain("Stale body");

    const req = await createLocalReq({ user: accounts.Writer as never, context: { bylineIntegration: { id: "test-app", name: "Test app", icon: "generic" } } }, payload);
    await expect(payload.update({ collection: "stories", id: storyId, draft: true, data: { headline: "Changed by an app" }, req, overrideAccess: false })).rejects.toMatchObject({ status: 409 });
  });

  it("refuses anonymous, foreign-origin, outsider and stale-generation sockets", async () => {
    const storyId = await newStory("Writer", "Private draft.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");

    const anonymous = browser(null, storyId, session.generation);
    await until(() => anonymous.conn.status().state === "closed");
    expect(anonymous.conn.status()).toMatchObject({ code: CLOSE.unauthenticated });

    const outsider = browser("Outsider", storyId, session.generation);
    await until(() => outsider.conn.status().state === "closed");
    expect(outsider.conn.status()).toMatchObject({ code: CLOSE.forbidden });
    expect(outsider.text()).toBe("");

    const stale = browser("Writer", storyId, "00000000-0000-0000-0000-000000000000");
    await until(() => stale.conn.status().state === "closed");
    expect(stale.conn.status()).toMatchObject({ code: CLOSE.staleGeneration });

    // A page on another site never gets a socket (the upgrade is refused; the client keeps retrying offline).
    const foreign = browser("Writer", storyId, session.generation, "https://evil.example");
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(foreign.conn.status().state).not.toBe("saved");
    expect(foreign.text()).toBe("");
    foreign.dispose();

    await expect(collabSession(await ctxFor("Outsider"), storyId)).rejects.toMatchObject({ status: 403 });
  });

  it("restoring a version saves the shared draft, retires it and sends everyone to reload", async () => {
    const storyId = await newStory("Writer", "Version one.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    typeInto(a.editor, 0, " Then more.");
    await a.conn.whenSaved();

    const ctx = await ctxFor("Editor");
    await saveCollaborativeDraft(ctx, storyId);
    const history = await storyVersions(ctx, storyId);
    const oldest = history.versions.at(-1)!;
    await restoreStoryVersion(ctx, storyId, { version: oldest.id, expected: history.latest });
    await until(() => a.conn.status().state === "closed");
    expect(a.conn.status()).toMatchObject({ code: CLOSE.retired });

    const next = await collabSession(await ctxFor("Writer"), storyId);
    if (!next.enabled) throw new Error("not enabled");
    expect(next.generation).not.toBe(session.generation);
    const reloaded = browser("Writer", storyId, next.generation);
    await until(() => reloaded.conn.status().state === "saved");
    expect(reloaded.text()).toBe("Version one.");
  });

  it("hears what it missed after losing the connection notices arrive on", async () => {
    const [changed, replaced] = [await newStory("Writer", "Opening."), await newStory("Writer", "Version one.")];
    const db = await collabDb(payload);
    const people: Array<ReturnType<typeof browser> & { document: { id: number } }> = [];
    for (const storyId of [changed, replaced]) {
      const session = await collabSession(await ctxFor("Writer"), storyId);
      if (!session.enabled) throw new Error("not enabled");
      const person = browser("Writer", storyId, session.generation);
      await until(() => person.conn.status().state === "saved");
      people.push({ ...person, document: (await activeDocument(db, storyId))! });
    }
    // Changes stored with no notice at all, as if they were made while it was away.
    const other = new Doc();
    const editor = storyEditor(payload);
    const binding = bindEditor(editor, other);
    applyUpdate(other, encodeStateAsUpdate(people[0]!.doc));
    await new Promise((resolve) => setTimeout(resolve, 0));
    const before = encodeStateVector(other);
    typeInto(editor, 0, " Written elsewhere.");
    await appendUpdate(db, people[0]!.document.id, encodeStateAsUpdate(other, before), { actor: Number(accounts.Editor!.id), origin: "direct" });
    binding.dispose();
    await db.update(collabDocuments).set({ state: "retired", retiredAt: new Date() }).where(eq(collabDocuments.id, people[1]!.document.id));
    expect(people[0]!.text()).toBe("Opening.");

    const ended = await db.execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and query like 'LISTEN byline_collab%'`);
    expect(ended.rows.length).toBeGreaterThan(0);
    await expect.poll(() => people[0]!.text(), { timeout: 8000 }).toBe("Opening. Written elsewhere.");
    await until(() => people[1]!.conn.status().state === "closed");
    expect(people[1]!.conn.status()).toMatchObject({ code: CLOSE.retired });
  });

  it("survives a restart: stored changes come back from PostgreSQL, and open browsers reconnect", async () => {
    const storyId = await newStory("Writer", "Before restart.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    typeInto(a.editor, 0, " Stored.");
    await a.conn.whenSaved();

    await server.stop();
    // Shutdown checkpoints: the Payload draft already has the change.
    expect(bodyText(await draft(storyId))).toContain("Stored.");
    server = new CollabServer({ payload, port, host: "127.0.0.1", origins: new Set([ORIGIN]) });
    await server.start();

    await until(() => a.conn.status().state === "saved", 15_000);
    typeInto(a.editor, 0, " After.");
    await a.conn.whenSaved();
    const b = browser("Editor", storyId, session.generation);
    await until(() => b.text() === "Before restart. Stored. After.");
  });

  it("is on by default, is chosen by editors, and never shares a Story the browser can't connect to", async () => {
    delete process.env.BYLINE_COLLABORATION;
    try {
      expect(await writingTogether((await ctxFor("Writer")).req)).toEqual({ mode: "on", locked: false });
      const storyId = await newStory("Writer", "Default story.");
      expect(await collabSession(await ctxFor("Writer"), storyId, false)).toMatchObject({ enabled: false, available: true });
      expect((await collabSession(await ctxFor("Writer"), storyId)).enabled).toBe(true);
      await expect(saveWritingTogether(await ctxFor("Writer"), "off")).rejects.toMatchObject({ status: 403 });
      expect(await saveWritingTogether(await ctxFor("Editor"), "off")).toEqual({ mode: "off", locked: false });
      expect((await collabSession(await ctxFor("Writer"), await newStory("Writer", "Off story."))).enabled).toBe(false);
      process.env.BYLINE_COLLABORATION = "pilot";
      expect(await writingTogether((await ctxFor("Writer")).req)).toEqual({ mode: "pilot", locked: true });
      await expect(saveWritingTogether(await ctxFor("Editor"), "on")).rejects.toMatchObject({ status: 409 });
    } finally {
      delete process.env.BYLINE_COLLABORATION;
      await saveWritingTogether(await ctxFor("Editor"), "on");
      process.env.BYLINE_COLLABORATION = "on";
    }
  });

  it("turning collaboration off saves the shared draft first, then retires it", async () => {
    process.env.BYLINE_COLLABORATION = "pilot";
    try {
      const storyId = await newStory("Writer", "Pilot story.");
      const off = await collabSession(await ctxFor("Writer"), storyId);
      expect(off).toMatchObject({ enabled: false, available: true, canToggle: true });
      const on = await setCollaboration(await ctxFor("Writer"), storyId, true);
      if (!on.enabled) throw new Error("not enabled");
      const a = browser("Writer", storyId, on.generation);
      await until(() => a.conn.status().state === "saved");
      typeInto(a.editor, 0, " Unsaved until now.");
      await a.conn.whenSaved();

      const after = await setCollaboration(await ctxFor("Writer"), storyId, false);
      expect(after.enabled).toBe(false);
      expect(bodyText(await draft(storyId))).toContain("Unsaved until now.");
      await until(() => a.conn.status().state === "closed");
      expect(a.conn.status()).toMatchObject({ code: CLOSE.retired });
      await expect(setCollaboration(await ctxFor("Outsider"), storyId, true)).rejects.toMatchObject({ status: 403 });
    } finally {
      process.env.BYLINE_COLLABORATION = "on";
    }
  });

  it("is saved only once a deletion is stored, and lets someone who can't write reconnect to a draft with deletions", async () => {
    const storyId = await newStory("Writer", "Delete the last word.");
    await payload.create({ collection: "tasks", data: { story: storyId, title: "Check the vote count", assignees: [accounts.Second!.id] } as never, user: accounts.Editor, overrideAccess: false });
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    a.editor.update(() => { (($getRoot().getFirstChild() as ElementNode).getFirstChild() as TextNode).spliceText(15, 6, ""); }, { discrete: true });
    // The deletion adds nothing to the clocks, but it is still a change waiting to be stored.
    expect(a.conn.status().state).toBe("saving");
    await a.conn.whenSaved();
    const rebuilt = browser("Editor", storyId, session.generation);
    await until(() => rebuilt.text() === "Delete the last");

    const reader = browser("Second", storyId, session.generation);
    await until(() => reader.text() === "Delete the last");
    expect(reader.conn.session()?.role).toBe("suggest");
    reader.conn.provider.disconnect();
    reader.conn.provider.connect();
    await until(() => reader.conn.provider.synced);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reader.conn.status().state).not.toBe("closed");
    // Following is all they may do.
    typeInto(reader.editor, 0, " Sneaked in.");
    await until(() => reader.conn.status().state === "closed");
    expect(reader.conn.status()).toMatchObject({ code: CLOSE.forbidden });
    expect(a.text()).toBe("Delete the last");
  });

  it("carries what wasn't stored into the next editor mount", async () => {
    const storyId = await newStory("Writer", "Carried.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    a.conn.provider.disconnect();
    typeInto(a.editor, 0, " Typed offline.");
    const carry = encodeStateAsUpdate(a.doc);
    a.dispose();
    const doc = new Doc();
    const editor = storyEditor(payload);
    const bound = bindEditor(editor, doc);
    const conn = connectStory({ url: `ws://127.0.0.1:${port}${COLLAB_PATH}`, storyId, generation: session.generation, doc, WebSocketPolyfill: socketFor(cookies.Writer!) });
    conn.start(carry);
    open.push({ conn, dispose: () => { conn.destroy(); bound.dispose(); } });
    await until(() => conn.status().state === "saved");
    // On screen as well as stored.
    expect(editor.getEditorState().read(() => $getRoot().getTextContent())).toBe("Carried. Typed offline.");
    await saveCollaborativeDraft(await ctxFor("Writer"), storyId);
    expect(bodyText(await draft(storyId))).toContain("Typed offline.");
  });

  it("keeps an editor's note when a staff writer saves with it, and refuses a staff writer changing one", async () => {
    const storyId = await newStory("Writer", "Copy.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const editor = browser("Editor", storyId, session.generation);
    const writer = browser("Writer", storyId, session.generation);
    await until(() => editor.conn.status().state === "saved" && writer.conn.status().state === "saved");
    const note = (text: string, id: string) => $parseSerializedNode({ type: "block", version: 2, format: "", fields: { id, blockType: "editorsNote", blockName: "", text } } as never);
    editor.editor.update(() => { $getRoot().append(note("Updated after the vote.", "note-1")); }, { discrete: true });
    await editor.conn.whenSaved();
    await until(() => JSON.stringify(writer.editor.getEditorState().toJSON()).includes("Updated after the vote."));
    typeInto(writer.editor, 0, " More copy.");
    await writer.conn.whenSaved();
    // The staff writer wrote last, so the version is theirs, but the editor's note is still in it.
    await saveCollaborativeDraft(await ctxFor("Writer"), storyId);
    const saved = await draft(storyId);
    expect(saved.versionActor).toBe(accounts.Writer!.id);
    expect(bodyText(saved)).toContain("More copy.");
    expect(bodyText(saved)).toContain("Updated after the vote.");

    writer.editor.update(() => { $getRoot().append(note("Not mine to add.", "note-2")); }, { discrete: true });
    await until(() => writer.conn.status().state === "closed");
    expect(writer.conn.status()).toMatchObject({ code: CLOSE.forbidden });
    await saveCollaborativeDraft(await ctxFor("Editor"), storyId);
    expect(bodyText(await draft(storyId))).not.toContain("Not mine to add.");
  });

  it("saves a draft whose last writer's account is gone", async () => {
    const leaver = await payload.create({ collection: "users", data: { name: "Leaver", role: "editor", enabled: true, email: "leaver@example.test", password: "local-fixture-password" } });
    const { token } = await payload.login({ collection: "users", data: { email: "leaver@example.test", password: "local-fixture-password" } });
    accounts.Leaver = { ...leaver, collection: "users" } as User;
    cookies.Leaver = `${payload.config.cookiePrefix}-token=${token}`;
    const storyId = await newStory("Writer", "Goodbye.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Leaver", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    typeInto(a.editor, 0, " My last line.");
    await a.conn.whenSaved();
    await payload.db.deleteOne({ collection: "users", where: { id: { equals: leaver.id } } });
    await saveCollaborativeDraft(await ctxFor("Editor"), storyId);
    expect(bodyText(await draft(storyId))).toContain("My last line.");
  });

  it("fences Payload's own restore and bulk updates, and hides a public story's rewrite from participants", async () => {
    const storyId = await newStory("Writer", "Published words.");
    const session = await collabSession(await ctxFor("Editor"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Editor", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    typeInto(a.editor, 0, " Written just before.");
    await a.conn.whenSaved();
    // A bulk update carries no id, so nothing downstream would fence it.
    await payload.update({ collection: "stories", where: { id: { equals: storyId } }, draft: true, data: { headline: "Council meets" }, overrideAccess: true });
    expect(bodyText(await draft(storyId))).toContain("Written just before.");

    typeInto(a.editor, 0, " And after.");
    await a.conn.whenSaved();
    const { docs } = await payload.findVersions({ collection: "stories", where: { parent: { equals: storyId } }, sort: "createdAt", limit: 1, depth: 0 });
    await payload.restoreVersion({ collection: "stories", id: docs[0]!.id, overrideAccess: true, user: accounts.Editor });
    const all = await payload.findVersions({ collection: "stories", where: { parent: { equals: storyId } }, limit: 50, depth: 0 });
    expect(all.docs.some((row) => JSON.stringify(row.version.body).includes("And after."))).toBe(true);

    await payload.create({ collection: "tasks", data: { story: storyId, title: "Photo", assignees: [accounts.Outsider!.id] } as never, user: accounts.Editor, overrideAccess: false });
    await payload.db.updateOne({ collection: "stories", id: storyId, data: { _status: "published" } });
    expect(await collabSession(await ctxFor("Outsider"), storyId)).toEqual({ enabled: false, available: false, canToggle: false });
  });

  it("removes the shared draft with a permanently deleted story", async () => {
    const storyId = await newStory("Writer", "Gone.");
    const session = await collabSession(await ctxFor("Writer"), storyId);
    if (!session.enabled) throw new Error("not enabled");
    const a = browser("Writer", storyId, session.generation);
    await until(() => a.conn.status().state === "saved");
    await payload.delete({ collection: "stories", id: storyId, overrideAccess: true, trash: true } as never);
    await until(() => a.conn.status().state === "closed");
    expect(await activeDocument(await collabDb(payload), storyId)).toBeNull();
  });
});
