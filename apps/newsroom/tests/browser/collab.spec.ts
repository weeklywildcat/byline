import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";

/** Writing together, with one browser context per person (docs/collaborative-writing.md#checking-it). */
const paragraph = (text: string) => ({ type: "paragraph", version: 1, direction: "ltr", format: "", indent: 0, textFormat: 0, textStyle: "", children: [{ type: "text", version: 1, text, format: 0, detail: 0, mode: "normal", style: "" }] });
const OPENING = "The council approved the library budget on Tuesday night.";
const SECOND = "Residents spoke for more than an hour before the vote.";
const THIRD = "The new budget adds Sunday hours at the main branch.";

type Person = { page: Page; context: BrowserContext; token: string; id: number };
const open: BrowserContext[] = [];
test.afterEach(async () => { await Promise.all(open.splice(0).map((context) => context.close())); });

async function signIn(browser: Browser, info: TestInfo, name: "maya" | "jordan" | "sam"): Promise<Person> {
  const { defaultBrowserType: _, ...options } = info.project.use as Record<string, unknown> & { baseURL: string };
  const context = await browser.newContext(options);
  open.push(context);
  const page = await context.newPage();
  const { token, id } = (JSON.parse(process.env.BYLINE_COLLAB_PEOPLE!) as Record<string, { token: string; id: number }>)[name]!;
  await context.addCookies([{ name: "payload-token", value: token, domain: "localhost", path: "/", httpOnly: true, sameSite: "Lax" }]);
  return { page, context, token, id };
}

async function api<T>(person: Person, info: TestInfo, method: "post" | "get" | "patch", path: string, data?: unknown): Promise<T> {
  const response = await person.page.request[method](path, { headers: { Authorization: `JWT ${person.token}`, Origin: info.project.use.baseURL! }, ...(data === undefined ? {} : { data }) });
  expect(response.ok(), `${path}: ${await response.text()}`).toBeTruthy();
  return await response.json() as T;
}

async function newStory(maya: Person, info: TestInfo, headline: string): Promise<number> {
  const { doc } = await api<{ doc: { id: number } }>(maya, info, "post", "/api/stories?draft=true", { headline: `${headline} on ${info.project.name}`, deck: "The vote was 5-2.", body: { root: { type: "root", version: 1, direction: "ltr", format: "", indent: 0, children: [OPENING, SECOND, THIRD].map(paragraph) } } });
  return doc.id;
}

const editor = (page: Page) => page.locator(".byline-article-canvas [data-lexical-editor]").first();
const saved = (page: Page) => expect(page.locator("[data-collab-status]").first()).toHaveAttribute("data-collab-status", "saved");
async function openStory({ page }: Person, story: number, query = "view=write") {
  await page.goto(`/admin/collections/stories/${story}?${query}`);
  await expect(editor(page)).toContainText("Residents spoke", { timeout: 60_000 });
}
/** Put the cursor after some words, by selecting them the way a person's browser would. */
async function select(page: Page, words: string, collapse: "start" | "end" | null = null) {
  await editor(page).evaluate((root, { words, collapse }) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent!.indexOf(words);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, collapse === "end" ? at + words.length : at);
      range.setEnd(node, collapse === "start" ? at : at + words.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`“${words}” isn't in one run of text`);
  }, { words, collapse });
  await page.waitForTimeout(100);
}
/** Undo until `words` are back. A pause while typing starts a new undo step, so a slow machine needs more than one. */
async function undoTo(page: Page, words: string): Promise<number> {
  for (let steps = 1; steps <= 30; steps++) {
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(150);
    if ((await editor(page).innerText()).includes(words)) return steps;
  }
  throw new Error(`Undo never brought back “${words}”`);
}
async function mode(page: Page, name: "writing" | "suggesting" | "viewing") {
  // Alone and writing, the mode is in More story actions; otherwise the header shows it.
  const shown = page.locator("[data-collab-menu]");
  if (await shown.count()) await shown.click();
  else {
    await page.getByRole("button", { name: "More story actions" }).click();
    await page.locator("[data-collab-submenu]").click();
  }
  await page.locator(`[data-collab-mode="${name}"]`).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  if (name !== "writing" || await shown.count()) await expect(shown).toHaveAttribute("aria-label", new RegExp(`Your mode: ${name}`, "i"));
}
/** Suggesting works on a copy of the draft, opened once the whole draft has arrived. */
async function suggesting(page: Page) {
  await expect(editor(page)).toHaveClass(/byline-suggesting/, { timeout: 60_000 });
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await expect(editor(page)).toContainText(OPENING);
}
/** Suggestions as the server has them, once there are this many. */
async function stored(person: Person, info: TestInfo, story: number, count: number) {
  let list: Array<{ id: number; proposed: unknown }> = [];
  await expect.poll(async () => { list = (await api<{ suggestions: typeof list }>(person, info, "get", `/api/byline/stories/${story}/suggestions`)).suggestions; return list.length; }).toBe(count);
  await expect(person.page.getByText("Suggestions saved")).toBeVisible();
  return list;
}
/** What the draft says to the server, never to a browser. */
async function draft(maya: Person, info: TestInfo, story: number): Promise<string> {
  const compared = await api<{ rows: Array<{ after: { text: string } | null }> }>(maya, info, "get", `/api/byline/stories/${story}/compare?from=current&to=current`);
  return compared.rows.map((row) => row.after?.text ?? "").join("\n");
}

/** For looking at: BYLINE_COLLAB_SHOTS=<folder>. */
const shot = async (page: Page, info: TestInfo, name: string) => { if (process.env.BYLINE_COLLAB_SHOTS) await page.screenshot({ path: `${process.env.BYLINE_COLLAB_SHOTS}/${info.project.name}-${name}.png` }); };

test("two people write at once, and a dropped connection loses nothing", async ({ browser }, info) => {
  const [maya, jordan] = [await signIn(browser, info, "maya"), await signIn(browser, info, "jordan")];
  const story = await newStory(maya, info, "Two writers");
  await Promise.all([openStory(maya, story), openStory(jordan, story)]);
  await Promise.all([saved(maya.page), saved(jordan.page)]);
  await expect(maya.page.locator("[data-collab-menu]")).toHaveAttribute("aria-label", /2 here/);
  await select(maya.page, "Tuesday night", "end");
  await select(jordan.page, "main branch", "end");
  await Promise.all([maya.page.keyboard.type(" after a long debate", { delay: 15 }), jordan.page.keyboard.type(" and at Eastside", { delay: 15 })]);
  for (const person of [maya, jordan]) {
    await expect(editor(person.page)).toContainText("on Tuesday night after a long debate.");
    await expect(editor(person.page)).toContainText("at the main branch and at Eastside.");
    await saved(person.page);
  }
  // Undo takes back your own typing, never someone else's.
  await undoTo(maya.page, OPENING);
  for (const person of [maya, jordan]) {
    await expect(editor(person.page)).toContainText(OPENING);
    await expect(editor(person.page)).toContainText("at the main branch and at Eastside.");
  }
  await jordan.context.setOffline(true);
  await jordan.page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await select(jordan.page, "Residents", "end");
  await jordan.page.keyboard.type(" and students");
  await select(maya.page, "an hour", "end");
  await maya.page.keyboard.type(" and a half");
  await jordan.context.setOffline(false);
  for (const person of [maya, jordan]) await expect(editor(person.page)).toContainText("Residents and students spoke for more than an hour and a half before the vote.", { timeout: 30_000 });
  await saved(jordan.page);
  await jordan.page.reload();
  await expect(editor(jordan.page)).toContainText("Residents and students spoke", { timeout: 60_000 });
  expect(await draft(maya, info, story)).toContain("Residents and students spoke for more than an hour and a half");
});

test("a suggestion stays out of the draft until someone accepts it", async ({ browser }, info) => {
  const [maya, jordan] = [await signIn(browser, info, "maya"), await signIn(browser, info, "jordan")];
  const story = await newStory(maya, info, "Suggesting");
  await openStory(jordan, story);
  await saved(jordan.page);
  await mode(jordan.page, "suggesting");
  await suggesting(jordan.page);
  await select(jordan.page, "Tuesday");
  await jordan.page.keyboard.type("Wednesday");
  await expect(editor(jordan.page).locator('span[style*="--byline-suggested"]')).toHaveText("Tuesday");
  await stored(jordan, info, story, 1);
  expect(await draft(maya, info, story)).toContain(OPENING);
  const steps = await undoTo(jordan.page, OPENING);
  await expect(editor(jordan.page).locator('span[style*="--byline-suggested"]')).toHaveCount(0);
  await expect(editor(jordan.page)).toContainText(OPENING);
  for (let step = 0; step < steps; step++) await jordan.page.keyboard.press("ControlOrMeta+Shift+z");
  await stored(jordan, info, story, 1);

  await openStory(maya, story, "view=write&panel=suggestions");
  await expect(editor(maya.page)).toContainText(OPENING);
  const card = maya.page.locator("[data-suggestion]");
  await expect(card).toHaveCount(1);
  await expect(card.locator("ins")).toHaveText("Wednesday");
  await expect(card.locator("del")).toHaveText("Tuesday");
  await card.locator("[data-accept]").click();
  for (const person of [maya, jordan]) await expect(editor(person.page)).toContainText("The council approved the library budget on Wednesday night.");
  await expect(card).toHaveCount(0);
  await expect(editor(jordan.page).locator('span[style*="--byline-suggested"]')).toHaveCount(0);

  // Turned down: it leaves the copy of whoever suggested it.
  await select(jordan.page, "Sunday", "start");
  await jordan.page.keyboard.type("longer ");
  await expect(card).toHaveCount(1);
  await card.locator("[data-reject]").click();
  await expect(editor(jordan.page)).toContainText(THIRD);
  await expect(card).toHaveCount(0);
  expect(await draft(maya, info, story)).toContain(THIRD);
});

test("a participant may suggest and read, never write", async ({ browser }, info) => {
  const [maya, sam] = [await signIn(browser, info, "maya"), await signIn(browser, info, "sam")];
  const story = await newStory(maya, info, "Participant");
  await api(maya, info, "post", "/api/tasks", { title: "Read it through", story, assignees: [sam.id] });
  await openStory(maya, story);
  await saved(maya.page);
  await openStory(sam, story);
  await expect(sam.page.locator("[data-collab-menu]")).toHaveAttribute("aria-label", /Your mode: Suggesting/);
  await sam.page.locator("[data-collab-menu]").click();
  await expect(sam.page.locator("[data-collab-mode]")).toHaveCount(2);
  await expect(sam.page.locator('[data-collab-mode="writing"]')).toHaveCount(0);
  await sam.page.keyboard.press("Escape");
  await suggesting(sam.page);
  await select(sam.page, "more than an hour");
  await sam.page.keyboard.type("nearly two hours");
  const list = await stored(sam, info, story, 1);
  await expect(editor(maya.page)).toContainText(SECOND);
  const refused = await sam.page.request.post(`/api/byline/stories/${story}/suggestions/decision`, { headers: { Authorization: `JWT ${sam.token}`, Origin: info.project.use.baseURL! }, data: { ids: list.map((entry) => entry.id), decision: "accept" } });
  expect(refused.status()).toBe(403);
});

test("comments keep to their words, and say when those are gone", async ({ browser }, info) => {
  const [maya, jordan] = [await signIn(browser, info, "maya"), await signIn(browser, info, "jordan")];
  const story = await newStory(maya, info, "Comments");
  await Promise.all([openStory(maya, story), openStory(jordan, story, "view=write&panel=comments")]);
  await saved(maya.page);
  await select(maya.page, "more than an hour");
  await maya.page.locator("[data-comment-on-selection]").click();
  const composer = maya.page.locator("[data-comment-composer]");
  await expect(composer).toContainText("more than an hour");
  await composer.getByRole("textbox", { name: "Comment" }).fill("Who timed this?");
  await composer.getByRole("button", { name: "Comment", exact: true }).click();
  const thread = jordan.page.locator("[data-comment]");
  await expect(thread).toContainText("Who timed this?");
  await expect(thread).not.toHaveAttribute("data-comment-lost", "");
  await thread.getByRole("button", { name: "Reply" }).click();
  await thread.getByRole("textbox", { name: "Reply" }).fill("I did.");
  await thread.getByRole("button", { name: "Reply" }).click();
  await expect(maya.page.locator("[data-comment]")).toContainText("I did.");
  // The words are rewritten: the comment stays, and says it has lost its place.
  await maya.page.getByRole("button", { name: "Close" }).first().click();
  await select(maya.page, "Residents spoke for more than an hour before the vote.");
  await maya.page.keyboard.type("Nobody came.");
  await expect(jordan.page.locator("[data-comment]")).toHaveAttribute("data-comment-lost", "");
  await jordan.page.locator("[data-comment]").getByRole("button", { name: "Resolve" }).click();
  await expect(jordan.page.locator("[data-comment]")).toHaveCount(0);
});

test("a comment on the draft keeps its context in Plan, and leads back to its words", async ({ browser }, info) => {
  const maya = await signIn(browser, info, "maya");
  const story = await newStory(maya, info, "Comment context");
  await openStory(maya, story);
  await saved(maya.page);
  await select(maya.page, "hour");
  await maya.page.locator("[data-comment-on-selection]").click();
  await maya.page.getByRole("textbox", { name: "Comment" }).fill("Is this right?");
  await maya.page.locator("[data-comment-composer]").getByRole("button", { name: "Comment", exact: true }).click();
  await expect(maya.page.locator("[data-comment]")).toContainText("Is this right?");
  await api(maya, info, "post", `/api/byline/stories/${story}/notes`, { text: "Who is shooting this?" });

  await maya.page.goto(`/admin/collections/stories/${story}?view=plan&section=activity`);
  const plan = maya.page.locator("[data-story-comments]");
  const inline = plan.locator("[data-comment]").filter({ hasText: "Is this right?" });
  await expect(inline.locator("[data-comment-about]")).toContainText("Residents spoke for more than an hour before the vote.");
  await expect(inline.locator("mark")).toHaveText("hour");
  // A comment on the whole Story has nothing to point at.
  const general = plan.locator("[data-comment]").filter({ hasText: "Who is shooting this?" });
  await expect(general).toBeVisible();
  await expect(general.locator("[data-comment-about]")).toHaveCount(0);
  await expect(general.getByRole("button", { name: "Show in Write" })).toHaveCount(0);
  await shot(maya.page, info, "plan-comment-context");

  await inline.getByRole("button", { name: "Show in Write" }).click();
  await expect(maya.page).toHaveURL(/view=write&panel=comments/);
  const thread = maya.page.locator("[data-writing-panel] [data-comment]").filter({ hasText: "Is this right?" });
  await expect(thread).toHaveAttribute("data-current", "");
  await expect(thread).not.toHaveAttribute("data-comment-lost", "");
  await shot(maya.page, info, "plan-comment-shown");
  await maya.page.goBack();
  await expect(inline).toBeVisible();
});

test("an alternative draft is written beside the story and merged where both agree", async ({ browser }, info) => {
  const maya = await signIn(browser, info, "maya");
  const story = await newStory(maya, info, "Alternatives");
  await openStory(maya, story, "view=write&panel=drafts");
  await saved(maya.page);
  await maya.page.locator("[data-new-alternative]").click();
  await maya.page.getByRole("textbox", { name: "Name" }).fill("Shorter opening");
  await maya.page.getByRole("button", { name: "Start writing" }).click();
  await expect(maya.page.locator("[data-alternative-banner]")).toContainText("Shorter opening");
  await saved(maya.page);
  const close = async () => { const button = maya.page.getByRole("button", { name: /^Close/ }).first(); if (await button.isVisible()) await button.click(); };
  await close();
  await select(maya.page, "Tuesday night");
  await maya.page.keyboard.type("Tuesday");
  await select(maya.page, "Sunday hours");
  await maya.page.keyboard.type("weekend hours");
  await saved(maya.page);
  expect(await draft(maya, info, story)).toContain(OPENING);
  await maya.page.locator("[data-alternative-banner]").getByRole("button").click();
  await expect(editor(maya.page)).toContainText(THIRD);
  await saved(maya.page);
  // The same words change in the draft too: that one needs a person.
  await select(maya.page, "Sunday hours");
  await maya.page.keyboard.type("evening hours");
  await saved(maya.page);
  await maya.page.locator("[data-writing-panel-button]").click();
  await maya.page.locator('[data-writing-panel-tab="drafts"]').click();
  await maya.page.locator("[data-merge-alternative]").click();
  const dialog = maya.page.locator("[data-merge-dialog]");
  await expect(dialog).toContainText("1 change needs your decision.");
  await expect(dialog.locator("[data-merge-confirm]")).toBeDisabled();
  await dialog.locator('[data-merge-item="conflict"]').getByText("Write a version that combines them").click();
  await dialog.getByRole("textbox").fill("The new budget adds evening and weekend hours at the main branch.");
  await dialog.locator("[data-merge-confirm]").click();
  await expect(dialog).toHaveCount(0);
  await expect(editor(maya.page)).toContainText("The new budget adds evening and weekend hours at the main branch.");
  await expect(editor(maya.page)).toContainText("The council approved the library budget on Tuesday.");
});

test("history says what changed, keeps a named version, and puts one passage back", async ({ browser }, info) => {
  const maya = await signIn(browser, info, "maya");
  const { page } = maya;
  const story = await newStory(maya, info, "History");
  await openStory(maya, story);
  await saved(page);
  await page.goto(`/admin/collections/stories/${story}?view=history`);
  await page.locator("[data-name-draft]").click();
  await page.getByRole("textbox", { name: "Name for this version" }).fill("Before the rewrite");
  await page.locator("[data-save-version-name]").click();
  await expect(page.getByRole("region", { name: "Versions" })).toContainText("Before the rewrite");

  await openStory(maya, story);
  await saved(page);
  await select(page, "Tuesday night");
  await page.keyboard.type("Monday morning");
  await select(page, "Sunday hours");
  await page.keyboard.type("weekend hours");
  await saved(page);
  await page.goto(`/admin/collections/stories/${story}?view=history`);
  await expect(page.locator("[data-version-summary]").first()).toBeVisible();
  const kept = page.locator("[data-slot=item]").filter({ hasText: "Before the rewrite" });
  await kept.locator("[data-compare-version]").click();
  const dialog = page.locator("[data-version-compare]");
  await expect(dialog.locator('[data-compare-row="changed"]')).toHaveCount(2);
  await expect(dialog.locator("ins")).toHaveText(["Monday", "morning", "weekend"]);
  await dialog.getByRole("button", { name: /^Restore this ?: The council/ }).click();
  await expect(dialog.locator('[data-compare-row="changed"]')).toHaveCount(1);
  await dialog.getByRole("button", { name: "Side by side" }).click();
  await expect(dialog.locator("del")).toHaveText("Sunday");
  const text = await draft(maya, info, story);
  expect(text).toContain(OPENING);
  expect(text).toContain("The new budget adds weekend hours at the main branch.");
});

test("a clash gets a decision, a set is previewed before it goes in, and publishing says what stays out", async ({ browser }, info) => {
  const [maya, jordan] = [await signIn(browser, info, "maya"), await signIn(browser, info, "jordan")];
  const story = await newStory(maya, info, "Clashes");
  // What publishing asks of any story.
  const section = await api<{ doc: { id: number } }>(maya, info, "post", "/api/sections", { name: `City ${info.project.name}`, slug: `city-${info.project.name}-${story}` });
  const { docs: [writer] } = await api<{ docs: Array<{ id: number }> }>(maya, info, "get", "/api/people?where[slug][equals]=maya-torres");
  await api(maya, info, "patch", `/api/stories/${story}?draft=true`, { section: section.doc.id, contributors: [writer!.id] });
  await openStory(jordan, story);
  await saved(jordan.page);
  await mode(jordan.page, "suggesting");
  await suggesting(jordan.page);
  await select(jordan.page, "Tuesday");
  await jordan.page.keyboard.type("Wednesday");
  await select(jordan.page, "more than an hour");
  await jordan.page.keyboard.type("nearly two hours");
  await select(jordan.page, "main branch");
  await jordan.page.keyboard.type("Eastside branch");
  await stored(jordan, info, story, 3);
  await jordan.context.close();

  await openStory(maya, story);
  await saved(maya.page);
  await select(maya.page, "Tuesday");
  await maya.page.keyboard.type("Thursday");
  await saved(maya.page);
  await maya.page.locator("[data-writing-panel-button]").click();
  const cards = maya.page.locator("[data-suggestion]");
  await expect(cards).toHaveCount(3);
  await maya.page.locator("[data-accept-all]").click();
  const preview = maya.page.getByRole("alertdialog");
  await expect(preview).toContainText("2 will go into the draft. 1 no longer fits and will wait for a decision.");
  await expect(preview.locator("li")).toHaveCount(3);
  await maya.page.locator("[data-bulk-confirm]").click();
  await expect(editor(maya.page)).toContainText("nearly two hours before the vote");
  await expect(editor(maya.page)).toContainText("at the Eastside branch");
  await expect(editor(maya.page)).toContainText("Thursday night");
  await expect(cards).toHaveCount(1);

  // One is still open, so publishing says it stays out.
  await maya.page.getByRole("button", { name: /^Close/ }).first().click();
  await maya.page.getByRole("button", { name: "More story actions" }).click();
  await maya.page.getByRole("menuitem", { name: "Publish now, without review" }).click();
  const warning = maya.page.getByRole("alertdialog");
  await expect(warning).toContainText("Publish with 1 open suggestion?");
  await shot(maya.page, info, "publish");
  await warning.locator("[data-publish-anyway]").click();
  const live = async () => JSON.stringify((await api<{ docs: Array<{ body: unknown }> }>(maya, info, "get", `/api/stories?where[id][equals]=${story}&where[_status][equals]=published&depth=0`)).docs.map((doc) => doc.body));
  await expect.poll(live, { timeout: 30_000 }).toContain("Thursday");
  expect(await live()).not.toContain("Wednesday");

  await maya.page.locator("[data-writing-panel-button]").click();
  await cards.getByRole("button", { name: "Resolve…" }).click();
  const dialog = maya.page.locator("[data-conflict-dialog]");
  await expect(dialog).toContainText("The same words were changed since this was suggested.");
  await dialog.getByText("Write a version that combines them").click();
  await dialog.getByRole("textbox", { name: "Combined version" }).fill("The council approved the library budget late on Thursday night.");
  await dialog.getByRole("button", { name: "Save this version" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cards).toHaveCount(0);
  await expect(editor(maya.page)).toContainText("The council approved the library budget late on Thursday night.");
  // Resolving it changed the draft, not what readers see.
  expect(await live()).not.toContain("late on Thursday");
});

test("someone reading along can comment, see suggestions in place and follow a writer", async ({ browser }, info) => {
  const [maya, jordan] = [await signIn(browser, info, "maya"), await signIn(browser, info, "jordan")];
  const story = await newStory(maya, info, "Reading along");
  await Promise.all([openStory(maya, story), openStory(jordan, story)]);
  await Promise.all([saved(maya.page), saved(jordan.page)]);
  await mode(jordan.page, "viewing");
  await expect(editor(jordan.page)).toHaveAttribute("contenteditable", "false");
  await select(maya.page, "main branch", "end");
  await maya.page.keyboard.type(" from March");
  await expect(editor(jordan.page)).toContainText("at the main branch from March.");
  await jordan.page.locator("[data-collab-menu]").click();
  await jordan.page.locator(`[data-collab-person="${maya.id}"]`).click();
  await expect(jordan.page.locator(".byline-followed-passage")).toContainText("from March");
  await select(maya.page, "Residents", "end");
  await maya.page.keyboard.type(" and staff");
  await expect(jordan.page.locator(".byline-followed-passage")).toContainText("Residents and staff");
  await jordan.page.keyboard.press("Shift");
  await expect(jordan.page.locator(".byline-followed-passage")).toHaveCount(0);
  await mode(maya.page, "suggesting");
  await suggesting(maya.page);
  await select(maya.page, "Tuesday");
  await maya.page.keyboard.type("Wednesday");
  await expect(editor(jordan.page).locator('span[style*="--byline-suggested"]')).toHaveText("Tuesday");
  await select(jordan.page, "library budget");
  await jordan.page.locator("[data-comment-on-selection]").click();
  await jordan.page.getByRole("textbox", { name: "Comment" }).fill("Which budget?");
  await jordan.page.locator("[data-comment-composer]").getByRole("button", { name: "Comment", exact: true }).click();
  await expect(jordan.page.locator("[data-comment]")).toContainText("Which budget?");
  await shot(jordan.page, info, "panel");
  await maya.page.evaluate(() => window.scrollTo(0, 0));
  await shot(maya.page, info, "header");
});
