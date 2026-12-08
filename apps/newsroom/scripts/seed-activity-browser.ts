/**
 * Throwaway local fixture for looking at newsroom activity in a browser
 * (docs/newsroom-activity.md): a few days of real changes made through the
 * Local API as real accounts, including work through ChatGPT and Claude and a
 * scheduled publication, spread back in time. Refuses any database not named
 * byline_newsroom_test_activity_browser*.
 *
 *   DATABASE_URL=postgres://localhost:5432/byline_newsroom_test_activity_browser npx tsx scripts/seed-activity-browser.ts
 *
 * Accounts (password `activity-browser-123456`): editor@ (Gibson Bell),
 * caroline@, jeremy@, addyson@ (staff), all @example.test.
 */
import pg from "pg";
import { mkdir, rm } from "node:fs/promises";
import sharp from "sharp";
import { createLocalReq, getPayload, type PayloadRequest } from "payload";

const database = new URL(process.env.DATABASE_URL ?? "postgres://localhost:5432/byline_newsroom_test_activity_browser");
const name = database.pathname.slice(1);
if (!/^byline_newsroom_test_activity_browser[a-z0-9_]*$/.test(name)) throw new Error("Refusing to reset a non-browser-test database.");
const admin = new URL(database);
admin.pathname = "/postgres";
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
await client.query(`CREATE DATABASE "${name}"`);
await client.end();
process.env.DATABASE_URL = database.toString();
process.env.PAYLOAD_SECRET = "activity-browser-fixture-secret-0123456789";
process.env.BYLINE_DB_PUSH = "1";
delete process.env.BYLINE_GOOGLE_CLIENT_ID;
process.env.BYLINE_NEWSROOM_URL = process.env.BYLINE_NEWSROOM_URL ?? "http://localhost:3097";
for (const [key, dir] of [["BYLINE_MEDIA_LOCAL_DIR", "/private/tmp/byline-activity-browser-media"], ["BYLINE_REPORTING_LOCAL_DIR", "/private/tmp/byline-activity-browser-files"], ["BYLINE_PUBLICATION_MEDIA_DIR", "/private/tmp/byline-activity-browser-publication"]] as const) {
  process.env[key] = dir;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
}
const { default: config } = await import("../src/payload.config");
const { actAsScheduledJob, actThroughApplication } = await import("../src/activity/attribution");
const { changeStoryNote } = await import("../src/newsroom/story-notes");
const { screenContext } = await import("../src/newsroom/screen-models");
const payload = await getPayload({ config });
const db = new pg.Client({ connectionString: database.toString() });
await db.connect();

/** Moves everything written since the last stamp to `hours` ago, so the feed reads like a real few days. */
let lastLog = 0;
let lastVersion = 0;
async function stamp(hours: number) {
  const when = new Date(Date.now() - hours * 3_600_000).toISOString();
  await db.query("update story_activity set created_at = $1, updated_at = $1 where id > $2", [when, lastLog]);
  await db.query("update _stories_v set created_at = $1, updated_at = $1 where id > $2", [when, lastVersion]);
  lastLog = Number((await db.query("select coalesce(max(id), 0) as id from story_activity")).rows[0].id);
  lastVersion = Number((await db.query("select coalesce(max(id), 0) as id from _stories_v")).rows[0].id);
}

async function portrait(top: string, bottom: string) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient></defs><rect width="400" height="400" fill="url(#g)"/><circle cx="200" cy="165" r="78" fill="#f4e3d3"/><path d="M60 400c0-90 62-150 140-150s140 60 140 150z" fill="#2f3b52"/></svg>`;
  const data = await sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
  return (await payload.create({ collection: "media", data: { alt: "Staff portrait", credit: "Byline fixture" }, file: { name: `portrait-${top.slice(1)}.jpg`, data, size: data.length, mimetype: "image/jpeg" }, overrideAccess: true })).id;
}

try {
  const password = "activity-browser-123456";
  const account = async (key: string, fullName: string, role: "editor" | "staff", title: string, picture?: number) => {
    const person = (await payload.create({ collection: "people", data: { name: fullName, slug: fullName.toLowerCase().replace(/\s+/g, "-"), status: "active", newsroomRole: title, hasProfilePage: true, ...(picture ? { portrait: picture } : {}) } })).id;
    const user = await payload.create({ collection: "users", data: { name: fullName, email: `${key}@example.test`, password, role, enabled: true, linkedPerson: person } });
    return { ...user, collection: "users" as const, person };
  };
  const editor = await account("editor", "Gibson Bell", "editor", "Editor-in-Chief", await portrait("#9cc3e6", "#4c7fb0"));
  const caroline = await account("caroline", "Caroline Elrod", "staff", "Staff Writer", await portrait("#f2c6a0", "#c9805a"));
  const jeremy = await account("jeremy", "Jeremy Lauten", "staff", "Sports Editor");
  const addyson = await account("addyson", "Addyson Reed", "staff", "Photographer");
  await stamp(80);

  type Who = typeof editor;
  const as = (who: Who) => createLocalReq({ user: who as never }, payload);
  const via = async (who: Who, app: { id: string; name: string; icon: "chatgpt" | "claude" }) => { const req = await as(who); actThroughApplication(req, app); return req; };
  const chatgpt = { id: "https://chatgpt.com/oauth/client.json", name: "ChatGPT", icon: "chatgpt" as const };
  const claude = { id: "byline-claude-connector", name: "Claude", icon: "claude" as const };
  const op = (req: PayloadRequest) => ({ req, overrideAccess: true as const });
  const plan = async (story: number) => (await payload.find({ collection: "story-plans", where: { story: { equals: story } }, limit: 1, overrideAccess: true })).docs[0]!;
  const edit = async (req: PayloadRequest, id: number, data: Record<string, unknown>) => payload.update({ collection: "stories", id, draft: true, autosave: true, data, ...op(req) } as never);
  const comment = async (req: PayloadRequest, story: number, text: string) => changeStoryNote(screenContext(req, "America/New_York"), story, null, { text });

  const news = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  const sports = (await payload.create({ collection: "sections", data: { name: "Sports", slug: "sports" } })).id;
  const arts = (await payload.create({ collection: "sections", data: { name: "Arts", slug: "arts" } })).id;
  await stamp(80);

  // Three days ago.
  const recruitment = (await payload.create({ collection: "collections", data: { name: "Spring staff recruitment", type: "operations", status: "active", lead: editor.id, members: [caroline.id], brief: "Grow the staff by six before the spring semester." }, ...op(await as(editor)) } as never)).id;
  await stamp(74);
  const canteen = (await payload.create({ collection: "stories", draft: true, data: { headline: "Canteen could return next semester", section: news, contributors: [caroline.person] }, ...op(await as(caroline)) } as never)).id;
  await stamp(70);
  const rivalry = (await payload.create({ collection: "stories", draft: true, data: { headline: "Patriot Games: a rivalry renewed", section: sports, contributors: [jeremy.person] }, ...op(await as(jeremy)) } as never)).id;
  await stamp(68);
  const band = (await payload.create({ collection: "stories", draft: true, data: { headline: "Band takes state for the third straight year", section: arts, contributors: [addyson.person] }, ...op(await as(addyson)) } as never)).id;
  await stamp(66);

  // Yesterday.
  for (const [index, color] of [{ r: 92, g: 120, b: 160 }, { r: 170, g: 110, b: 80 }, { r: 80, g: 140, b: 100 }].entries()) {
    const data = await sharp({ create: { width: 1200, height: 800, channels: 3, background: color } }).jpeg().toBuffer();
    await payload.create({ collection: "media", data: { alt: `Band at state, ${index + 1}`, credit: "Addyson Reed" }, file: { name: `band-state-${index + 1}.jpg`, data, size: data.length, mimetype: "image/jpeg" }, ...op(await as(addyson)) } as never);
  }
  await stamp(29);
  await edit(await as(caroline), canteen, { headline: "Canteen could return next semester, district says" });
  await stamp(27);
  await comment(await as(editor), canteen, "Can we get the district's cost estimate in the second graf?");
  await stamp(26);
  await payload.create({ collection: "tasks", data: { collection: recruitment, title: "Print 40 posters", assignees: [caroline.id], createdBy: editor.id }, ...op(await as(editor)) } as never);
  await stamp(25);
  await edit(await as(addyson), band, { headline: "Band takes state for the third straight year" });
  await stamp(23);

  // Today.
  await edit(await via(caroline, chatgpt), canteen, { headline: "Canteen could return next semester, district says", dek: "The board will vote on a vendor contract in January." });
  await stamp(7);
  await payload.create({ collection: "tasks", data: { story: canteen, title: "Confirm the vendor's bid amount", assignees: [caroline.id] }, ...op(await via(caroline, chatgpt)) } as never);
  await stamp(6.9);
  await comment(await via(jeremy, claude), rivalry, "Draft lede and three stat lines are in. Coach's quotes still to come.");
  await stamp(5);
  const canteenPlan = await plan(canteen);
  await payload.update({ collection: "story-plans", id: canteenPlan.id, data: { workflow: "editing", editor: editor.id }, ...op(await as(editor)) } as never);
  await stamp(4);
  await payload.update({ collection: "stories", id: band, data: { _status: "published" }, ...op(await as(editor)) } as never);
  await stamp(3);
  const scheduled = await as(editor);
  actAsScheduledJob(scheduled, editor.id);
  await payload.update({ collection: "stories", id: rivalry, data: { _status: "published" }, ...op(scheduled) } as never);
  await stamp(2);
  const task = (await payload.find({ collection: "tasks", where: { collection: { equals: recruitment } }, limit: 1, overrideAccess: true })).docs[0]!;
  await payload.update({ collection: "tasks", id: task.id, data: { state: "completed" }, ...op(await as(caroline)) } as never);
  await stamp(1.2);
  await edit(await as(jeremy), rivalry, { headline: "Patriot Games: a rivalry renewed under the lights" });
  await stamp(0.3);
  await comment(await as(caroline), canteen, "Added the cost estimate. Ready for another look.");
  await stamp(0.1);

  console.log(JSON.stringify({ canteen, rivalry, band, recruitment, users: { editor: editor.id, caroline: caroline.id, jeremy: jeremy.id, addyson: addyson.id } }));
} finally {
  await db.end();
  await payload.db.destroy?.();
}
process.exit(0);
