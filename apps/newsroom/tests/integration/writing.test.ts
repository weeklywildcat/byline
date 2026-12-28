import { plainPassage, retext, toPassage, type ProposedChange, type SerializedNode } from "@byline/editor/passages";
import { createLocalReq, getPayload, type Payload } from "payload";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collabDb } from "../../src/collab/db";
import { collabSession } from "../../src/collab/session";
import { screenContext } from "../../src/newsroom/screen-models";
import { storyVersions } from "../../src/newsroom/story-history";
import { changeStoryNote, storyNotes } from "../../src/newsroom/story-notes";
import type { Story, User } from "../../src/payload-types";
import { changeAlternative, createAlternative, discardAlternative, mergeAlternative, mergePreview, openAlternative, storyAlternativeList } from "../../src/writing/alternatives";
import { nameVersion, pruneVersions } from "../../src/writing/checkpoints";
import { compareDrafts, restorePassage, versionCounts } from "../../src/writing/compare";
import { changeDraft, readDraft } from "../../src/writing/draft";
import { createChangeset, decideSuggestions, openSuggestionCount, saveOwnSuggestions, settleSuggestion, storySuggestionList, suggestionConflict } from "../../src/writing/suggestions";

let payload: Payload;
const accounts: Record<string, User> = {};

const paragraph = (text: string) => plainPassage(text).node;
const body = (...texts: string[]) => ({ root: { type: "root", version: 1, direction: "ltr", format: "", indent: 0, children: texts.map(paragraph) } });
const ctxFor = async (who: string) => screenContext(await createLocalReq({ user: accounts[who] as never }, payload), "UTC");
const status = (code: number) => expect.objectContaining({ status: code });

async function newStory(who: string, ...texts: string[]) {
  const story = await payload.create({ collection: "stories", draft: true, data: { headline: "Council meets", body: body(...texts) } as never, user: accounts[who], overrideAccess: false });
  return story.id as number;
}
async function sharedStory(who: string, ...texts: string[]) {
  const id = await newStory(who, ...texts);
  await collabSession(await ctxFor(who), id);
  return id;
}
/** Give someone a part in the story without letting them edit it. */
async function takePart(who: string, story: number) {
  await payload.create({ collection: "tasks", data: { story, title: "Read it through", assignees: [accounts[who]!.id] } as never, user: accounts.Editor, overrideAccess: false });
}
const texts = async (story: number, key = "main") => (await readDraft((await ctxFor("Editor")).req, story, key)).passages.map((entry) => entry.passage.text);
const draftOf = async (story: number) => readDraft((await ctxFor("Editor")).req, story);
/** What the suggesting editor sends for a passage rewritten as `text`. */
async function rewrite(story: number, index: number, text: string): Promise<ProposedChange> {
  const entry = (await draftOf(story)).passages[index]!;
  return { passages: [entry.id], after: null, base: [entry.passage.node], proposed: [retext(entry.passage, text).node] };
}
async function suggest(who: string, story: number, changes: ProposedChange[]) {
  return saveOwnSuggestions(await ctxFor(who), story, { generation: (await draftOf(story)).generation, changes });
}
/** An editor rewrites a passage in the accepted draft. */
async function edit(story: number, index: number, text: string | null, key = "main", who = "Editor") {
  await changeDraft((await ctxFor(who)).req, story, (draft) => ({ passages: draft.passages.flatMap((entry, from) => (from !== index ? [{ from, node: entry.passage.node }] : text === null ? [] : [{ from, node: retext(entry.passage, text).node }])) }), { key });
}
const received = async (who: string, kind: string, story: number) => (await payload.find({ collection: "notifications", where: { and: [{ recipient: { equals: accounts[who]!.id } }, { kind: { equals: kind } }, { story: { equals: story } }] }, overrideAccess: true, pagination: false })).docs;

beforeAll(async () => {
  const url = new URL(process.env.DATABASE_URL!);
  url.pathname += "_writing";
  process.env.DATABASE_URL = url.toString();
  process.env.BYLINE_COLLABORATION = "on";
  const { default: config } = await import("../../src/payload.config");
  payload = await getPayload({ config });
  for (const [name, role] of [["Editor", "editor"], ["Writer", "staff"], ["Reader", "staff"], ["Second", "staff"], ["Outsider", "staff"]] as const) {
    const user = await payload.create({ collection: "users", data: { name, role, enabled: true, email: `${name.toLowerCase()}@example.test`, password: "local-fixture-password" } });
    accounts[name] = { ...user, collection: "users" } as User;
  }
});

afterAll(async () => {
  delete process.env.BYLINE_COLLABORATION;
  await payload?.db?.destroy?.();
});

describe("suggested changes", () => {
  it("keeps the accepted draft untouched, keeps ids while someone types, and decides only once", async () => {
    const story = await sharedStory("Writer", "The council met on Tuesday.", "Residents spoke for an hour.");
    await takePart("Reader", story);
    const first = await suggest("Reader", story, [await rewrite(story, 0, "The council met on Wednesday.")]);
    expect(first.suggestions).toHaveLength(1);
    const id = first.suggestions[0]!.id;
    expect(first.suggestions[0]).toMatchObject({ kind: "replace", status: "pending", author: { name: "Reader" }, can: { decide: false, edit: true } });
    expect(await texts(story)).toEqual(["The council met on Tuesday.", "Residents spoke for an hour."]);
    expect(JSON.stringify((await payload.findByID({ collection: "stories", id: story, draft: true, depth: 0 }) as Story).body)).not.toContain("Wednesday");

    // More typing in the same place is the same suggestion.
    const more = await suggest("Reader", story, [await rewrite(story, 0, "The council met on Wednesday night."), await rewrite(story, 1, "Residents spoke for two hours.")]);
    expect(more.suggestions.map((entry) => entry.id)).toContain(id);
    expect(more.suggestions).toHaveLength(2);
    expect(await received("Writer", "suggestions", story)).toHaveLength(1);

    const reader = await ctxFor("Reader");
    await expect(decideSuggestions(reader, story, { ids: [id], decision: "accept" })).rejects.toEqual(status(403));
    await expect(decideSuggestions(await ctxFor("Outsider"), story, { ids: [id], decision: "accept" })).rejects.toEqual(status(403));
    await expect(storySuggestionList(await ctxFor("Outsider"), story)).rejects.toEqual(status(403));

    const accepted = await decideSuggestions(await ctxFor("Writer"), story, { ids: [id], decision: "accept" });
    expect(accepted.outcomes).toEqual([{ id, result: "accepted" }]);
    expect((await texts(story))[0]).toBe("The council met on Wednesday night.");
    const again = await decideSuggestions(await ctxFor("Writer"), story, { ids: [id], decision: "accept" });
    expect(again.outcomes).toEqual([{ id, result: "already" }]);
    expect((await texts(story))[0]).toBe("The council met on Wednesday night.");

    // The version says who wrote the words as well as who accepted them; the byline doesn't move.
    const saved = await payload.findByID({ collection: "stories", id: story, draft: true, depth: 0 }) as Story;
    expect(saved.versionContributors).toEqual(expect.arrayContaining([accounts.Reader!.id]));
    expect(saved.contributors ?? []).toEqual([]);
    expect(await received("Reader", "suggestionDecisions", story)).toHaveLength(1);
    expect(await openSuggestionCount(reader.req, story)).toBe(1);
  });

  it("accepts around words changed since, and marks a change to the same words as conflicted", async () => {
    const story = await sharedStory("Writer", "The council met on Tuesday to vote on the budget.");
    await takePart("Reader", story);
    const change = await rewrite(story, 0, "The council met on Wednesday to vote on the budget.");
    const { suggestions } = await suggest("Reader", story, [change]);
    await edit(story, 0, "The city council met on Tuesday to vote on the budget.");
    const writer = await ctxFor("Writer");
    const preview = await decideSuggestions(writer, story, { ids: [suggestions[0]!.id], decision: "accept", preview: true });
    expect(preview.outcomes[0]!.result).toBe("accepted");
    expect((await texts(story))[0]).toContain("Tuesday");
    await decideSuggestions(writer, story, { ids: [suggestions[0]!.id], decision: "accept" });
    expect(await texts(story)).toEqual(["The city council met on Wednesday to vote on the budget."]);

    const second = await suggest("Reader", story, [await rewrite(story, 0, "The city council met on Friday to vote on the budget.")]);
    const id = second.suggestions[0]!.id;
    await edit(story, 0, "The city council met on Monday to vote on the budget.");
    const result = await decideSuggestions(writer, story, { ids: [id], decision: "accept" });
    expect(result.outcomes).toEqual([{ id, result: "conflicted", reason: "edited" }]);
    expect((await texts(story))[0]).toContain("Monday");
    const passage = (await draftOf(story)).passages[0]!;
    // Side by side: what it was made to, what it says, and the passage it most likely belongs in.
    expect(await suggestionConflict(writer, story, id)).toMatchObject({ original: "The city council met on Wednesday to vote on the budget.", proposed: "The city council met on Friday to vote on the budget.", reason: "edited", passage: passage.id, passages: [{ id: passage.id, text: passage.passage.text }] });
    await expect(suggestionConflict(await ctxFor("Reader"), story, id)).rejects.toEqual(status(403));
    await expect(settleSuggestion(writer, story, id, { use: "proposed", passage: passage.id, current: "something older" })).rejects.toEqual(status(409));
    await settleSuggestion(writer, story, id, { use: "text", text: "The city council met Monday, not Friday.", passage: passage.id, current: passage.passage.text });
    expect(await texts(story)).toEqual(["The city council met Monday, not Friday."]);
    expect((await storySuggestionList(writer, story, { status: "all" })).suggestions.find((entry) => entry.id === id)?.status).toBe("accepted");
  });

  it("accepts a set at once: new passages keep their order, edits to one passage combine, clashes are reported", async () => {
    const story = await sharedStory("Writer", "One two three four five six seven.", "Second.", "Third.");
    await takePart("Reader", story);
    await takePart("Second", story);
    const draft = await draftOf(story);
    const at = draft.passages[0]!;
    await suggest("Reader", story, [
      await rewrite(story, 0, "One TWO three four five six seven."),
      { passages: [], after: at.id, base: [], proposed: [paragraph("New A.")] },
      { passages: [draft.passages[2]!.id], after: null, base: [draft.passages[2]!.passage.node], proposed: [] }
    ]);
    await suggest("Second", story, [
      await rewrite(story, 0, "One two three four five SIX seven."),
      { passages: [], after: at.id, base: [], proposed: [paragraph("New B.")] },
      await rewrite(story, 2, "Third, reworded.")
    ]);
    const writer = await ctxFor("Writer");
    const { suggestions } = await storySuggestionList(writer, story);
    expect(suggestions).toHaveLength(6);
    const result = await decideSuggestions(writer, story, { ids: suggestions.map((entry) => entry.id), decision: "accept" });
    expect(result.outcomes.filter((entry) => entry.result === "accepted")).toHaveLength(5);
    expect(result.outcomes.filter((entry) => entry.result === "conflicted")).toEqual([expect.objectContaining({ reason: "missing" })]);
    expect(await texts(story)).toEqual(["One TWO three four five SIX seven.", "New A.", "New B.", "Second."]);
  });

  it("withdraws what is typed and removed, lets only its author withdraw, and rejects without touching the draft", async () => {
    const story = await sharedStory("Writer", "A quiet afternoon.");
    await takePart("Reader", story);
    await suggest("Reader", story, [await rewrite(story, 0, "A loud afternoon.")]);
    expect((await suggest("Reader", story, [])).suggestions).toHaveLength(0);
    const { suggestions } = await suggest("Reader", story, [await rewrite(story, 0, "A loud evening.")]);
    const ids = suggestions.map((entry) => entry.id);
    await expect(decideSuggestions(await ctxFor("Writer"), story, { ids, decision: "withdraw" })).rejects.toEqual(status(403));
    await decideSuggestions(await ctxFor("Writer"), story, { ids, decision: "reject" });
    expect(await texts(story)).toEqual(["A quiet afternoon."]);
    // A browser that hadn't heard sends it again: it is told, and nothing is suggested twice.
    const again = await suggest("Reader", story, [await rewrite(story, 0, "A loud evening.")]);
    expect(again.suggestions).toHaveLength(0);
    expect(again.decided).toEqual([{ index: 0, status: "rejected" }]);
    expect(await received("Reader", "suggestionDecisions", story)).toHaveLength(1);
  });

  it("refuses blocks, unsafe links, styles and stale generations", async () => {
    const story = await sharedStory("Writer", "Read more here.");
    const good = await rewrite(story, 0, "Read more now.");
    const link = (url: string): SerializedNode => ({ ...paragraph("x"), children: [{ type: "link", version: 3, direction: "ltr", format: "", indent: 0, fields: { linkType: "custom", newTab: false, url }, children: toPassage(paragraph("here")).node.children! }] });
    await expect(suggest("Writer", story, [{ ...good, proposed: [link("javascript:alert(1)")] }])).rejects.toEqual(status(422));
    await expect(suggest("Writer", story, [{ ...good, proposed: [{ type: "block", version: 2, format: "", fields: { id: "a", blockType: "editorNote" } }] }])).rejects.toEqual(status(422));
    await expect(suggest("Writer", story, [{ ...good, proposed: [{ ...good.proposed[0]!, onclick: "x" }] }])).rejects.toEqual(status(422));
    await expect(saveOwnSuggestions(await ctxFor("Writer"), story, { generation: "older", changes: [good] })).rejects.toEqual(status(409));
    expect((await suggest("Writer", story, [{ ...good, proposed: [link("https://example.test/more")] }])).suggestions).toHaveLength(1);
  });

  it("takes an app's targeted edits only when the original text matches exactly, as one set", async () => {
    const story = await newStory("Writer", "The board met on Tuesday and voted.", "It rained.");
    const writer = await ctxFor("Writer");
    await collabSession(writer, story);
    const draft = await draftOf(story);
    const passage = draft.passages[0]!.id;
    await expect(createChangeset(writer, story, { title: "Dates", edits: [{ passage, original: "The board met Tuesday and voted.", text: "x" }] })).rejects.toEqual(expect.objectContaining({ status: 409, data: expect.objectContaining({ code: "original_changed" }) }));
    const { changeset, suggestions } = await createChangeset(writer, story, {
      title: "Dates", note: "From the minutes", expectedRevision: draft.revision,
      edits: [{ passage, original: draft.passages[0]!.passage.text, text: "The school board met on Tuesday and adjourned." }, { after: draft.passages[1]!.id, insert: "It cleared by noon." }]
    });
    expect(suggestions.length).toBe(3);
    expect(suggestions.every((entry) => entry.changeset?.id === changeset.id)).toBe(true);
    await decideSuggestions(writer, story, { ids: suggestions.map((entry) => entry.id), decision: "accept" });
    expect(await texts(story)).toEqual(["The school board met on Tuesday and adjourned.", "It rained.", "It cleared by noon."]);
  });
});

describe("comments on the draft", () => {
  it("anchors to the words, tells the people mentioned who can open the story, and stays private after publication", async () => {
    const story = await sharedStory("Writer", "The council met on Tuesday.");
    await takePart("Reader", story);
    const draft = await draftOf(story);
    const before = draft.passages[0]!.passage.text;
    const saved = await changeStoryNote(await ctxFor("Writer"), story, null, { text: "Check the day", anchor: { generation: draft.generation, passage: draft.passages[0]!.id, before, start: 19, end: 26, quote: "a lie" }, mentions: [accounts.Reader!.id, accounts.Outsider!.id] });
    expect(saved).toMatchObject({ saved: true, notReached: ["Outsider"] });
    expect(await received("Reader", "mentions", story)).toHaveLength(1);
    expect(await received("Outsider", "mentions", story)).toHaveLength(0);
    const mine = await storyNotes(await ctxFor("Reader"), story, false, 1, { onDraft: true });
    expect(mine.threads[0]!.anchor).toMatchObject({ quote: "Tuesday" });
    // A published story's rewrite, and what is said about it, belong to its managers.
    const { sql } = await import("drizzle-orm");
    await (await collabDb(payload)).execute(sql`update "stories" set "_status" = 'published' where "id" = ${story}`);
    expect((await storyNotes(await ctxFor("Reader"), story, false, 1, { onDraft: true })).threads).toHaveLength(0);
    expect((await storyNotes(await ctxFor("Writer"), story, false, 1, { onDraft: true })).threads).toHaveLength(1);
    await expect(storySuggestionList(await ctxFor("Reader"), story)).rejects.toEqual(status(403));
  });
});

describe("versions", () => {
  it("names a version, keeps it past pruning, and shows who wrote it", async () => {
    const story = await sharedStory("Writer", "First take.");
    const writer = await ctxFor("Writer");
    const named = await nameVersion(writer, story, { name: "Before the rewrite" });
    for (let index = 0; index < 3; index += 1) await edit(story, 0, `Take ${index + 2}.`);
    const db = await collabDb(payload);
    const count = async () => (await payload.countVersions({ collection: "stories", where: { parent: { equals: story } } })).totalDocs;
    const total = await count();
    expect(await pruneVersions(db, story)).toBe(0);
    expect(await count()).toBe(total);
    const history = await storyVersions(writer, story);
    expect(history.versions.find((entry) => String(entry.id) === String(named.version))?.name).toBe("Before the rewrite");
    await expect(nameVersion(await ctxFor("Outsider"), story, { name: "Mine" })).rejects.toEqual(status(403));
    const other = await newStory("Writer", "Elsewhere.");
    const foreign = await nameVersion(writer, other, { name: "Other story" });
    await expect(nameVersion(writer, story, { version: foreign.version, name: "Stolen" })).rejects.toEqual(status(404));
  });

  it("prunes ordinary versions past the limit but not a named one or an alternative's base", async () => {
    const story = await newStory("Writer", "Base.");
    const writer = await ctxFor("Writer");
    const named = await nameVersion(writer, story, { name: "Keep me" });
    const alternative = await createAlternative(writer, story, { name: "Shorter" });
    const db = await collabDb(payload);
    const { sql } = await import("drizzle-orm");
    await db.execute(sql`insert into "_stories_v" ("parent_id", "version_headline", "version__status", "created_at", "updated_at") select ${story}, 'filler', 'draft', now() + (n || ' seconds')::interval, now() + (n || ' seconds')::interval from generate_series(1, 230) n`);
    expect(await pruneVersions(db, story)).toBeGreaterThanOrEqual(30);
    const left = (await payload.findVersions({ collection: "stories", where: { parent: { equals: story } }, pagination: false, depth: 0, select: { parent: true } as never })).docs.map((row) => String(row.id));
    expect(left).toContain(String(named.version));
    expect(left).toContain(String(alternative.baseVersion));
    expect(left.length).toBeLessThanOrEqual(202);
  });

  it("compares any two versions and puts one passage back without touching the rest", async () => {
    const story = await sharedStory("Writer", "The council met on Tuesday.", "Residents spoke.", "It ended late.");
    const writer = await ctxFor("Writer");
    const { version } = await nameVersion(writer, story, { name: "Start" });
    await edit(story, 0, "The council met on Wednesday.");
    await edit(story, 1, null);
    await changeDraft(writer.req, story, () => ({ fields: { headline: "Council votes" } }));
    const compared = await compareDrafts(writer, story, { from: String(version), to: "current" });
    expect(compared.rows.map((row) => row.change)).toEqual(["changed", "removed", "same"]);
    expect(compared.rows[0]!.parts).toEqual(expect.arrayContaining([expect.objectContaining({ change: "removed", text: "Tuesday" }), expect.objectContaining({ change: "added", text: "Wednesday" })]));
    expect(compared.fields.map((entry) => entry.field)).toEqual(["headline"]);
    await expect(restorePassage(writer, story, { from: String(version), row: compared.rows[1]!.id, current: "not what is there" })).rejects.toEqual(status(409));
    await restorePassage(writer, story, { from: String(version), row: compared.rows[1]!.id, current: null });
    expect(await texts(story)).toEqual(["The council met on Wednesday.", "Residents spoke.", "It ended late."]);
    await restorePassage(writer, story, { from: String(version), field: "headline", current: "Council votes" });
    expect((await draftOf(story)).fields.headline).toBe("Council meets");
    const versions = (await storyVersions(writer, story)).versions.map((entry) => String(entry.id));
    expect(Object.keys(await versionCounts(writer, story, versions))).toHaveLength(versions.length - 1);
    await takePart("Reader", story);
    await expect(compareDrafts(await ctxFor("Reader"), story, { from: String(version), to: "current" })).rejects.toEqual(status(403));
  });
});

describe("alternative drafts", () => {
  it("merges changes on both sides, asks about clashes, and closes once merged", async () => {
    const story = await sharedStory("Writer", "The council met on Tuesday.", "Residents spoke for an hour.", "It ended late.");
    await takePart("Reader", story);
    const reader = await ctxFor("Reader");
    const alternative = await createAlternative(reader, story, { name: "Reader's take" });
    const key = `alt:${alternative.id}`;
    expect(await openAlternative(reader, story, alternative.id)).toMatchObject({ role: "write", draft: key });
    await takePart("Second", story);
    expect(await openAlternative(await ctxFor("Second"), story, alternative.id)).toMatchObject({ role: "view" });
    await expect(openAlternative(await ctxFor("Outsider"), story, alternative.id)).rejects.toEqual(status(403));

    await edit(story, 0, "The council gathered on Monday.", key, "Editor");
    await edit(story, 2, "It ended after midnight.", key, "Editor");
    await edit(story, 0, "The council convened on Friday.");
    await edit(story, 1, "Residents spoke for two hours.");
    expect(await texts(story)).toEqual(["The council convened on Friday.", "Residents spoke for two hours.", "It ended late."]);

    await changeAlternative(reader, story, alternative.id, { status: "submitted" });
    expect(await received("Writer", "suggestions", story)).toHaveLength(1);
    await expect(mergePreview(reader, story, alternative.id)).rejects.toEqual(status(403));
    const writer = await ctxFor("Writer");
    const preview = await mergePreview(writer, story, alternative.id);
    expect(preview).toMatchObject({ conflicts: 1, changes: 2 });
    await expect(mergeAlternative(writer, story, alternative.id, { revision: preview.revision })).rejects.toEqual(expect.objectContaining({ status: 409, data: expect.objectContaining({ code: "unsettled" }) }));
    expect((await storyAlternativeList(writer, story)).alternatives[0]!.status).toBe("submitted");
    const conflict = preview.items.find((item) => item.state === "conflict")!;
    const merged = await mergeAlternative(writer, story, alternative.id, { revision: preview.revision, choices: { [conflict.id]: { use: "text", text: "The council gathered on Friday." } } });
    expect(merged).toMatchObject({ merged: true, already: false });
    expect(await texts(story)).toEqual(["The council gathered on Friday.", "Residents spoke for two hours.", "It ended after midnight."]);
    expect(await mergeAlternative(writer, story, alternative.id, { revision: preview.revision })).toMatchObject({ already: true });
    expect((await storyVersions(writer, story)).versions.some((entry) => entry.name === "Before merging “Reader's take”")).toBe(true);
    await expect(openAlternative(reader, story, alternative.id)).rejects.toEqual(status(409));
  });

  it("notices either draft changing after the preview, and can be archived, reopened and discarded", async () => {
    const story = await sharedStory("Writer", "One.", "Two.");
    const writer = await ctxFor("Writer");
    const alternative = await createAlternative(writer, story, { name: "Other" });
    await openAlternative(writer, story, alternative.id);
    await edit(story, 1, "Two, longer.", `alt:${alternative.id}`);
    const preview = await mergePreview(writer, story, alternative.id);
    await edit(story, 0, "One, changed.");
    await expect(mergeAlternative(writer, story, alternative.id, { revision: preview.revision })).rejects.toEqual(expect.objectContaining({ status: 409, data: expect.objectContaining({ code: "stale_revision" }) }));
    await changeAlternative(writer, story, alternative.id, { status: "archived" });
    await expect(openAlternative(writer, story, alternative.id)).rejects.toEqual(status(409));
    await changeAlternative(writer, story, alternative.id, { status: "open" });
    await openAlternative(writer, story, alternative.id);
    expect(await texts(story, `alt:${alternative.id}`)).toEqual(["One.", "Two, longer."]);
    await expect(discardAlternative(await ctxFor("Outsider"), story, alternative.id)).rejects.toEqual(status(403));
    await discardAlternative(writer, story, alternative.id);
    expect((await storyAlternativeList(writer, story)).alternatives).toHaveLength(0);
    await payload.delete({ collection: "stories", id: story, overrideAccess: true });
  });
});
