/**
 * A fresh newsroom for trying writing together in a browser: two editors and
 * a staff writer, one with a portrait, and a Story with a few paragraphs.
 *
 *   DATABASE_URL=postgres://localhost:5432/byline_newsroom_test_collab_browser \
 *   PAYLOAD_SECRET=collab-browser-fixture-secret-0123456789 BYLINE_DB_PUSH=0 \
 *   node --import tsx scripts/seed-collab-browser.ts
 *
 * Sign in as maya@example.test, jordan@example.test or sam@example.test with
 * the password "collab-fixture-password". The database is dropped first.
 */
import { getPayload } from "payload";
import pg from "pg";
import sharp from "sharp";

const url = new URL(process.env.DATABASE_URL!);
const name = url.pathname.slice(1);
if (!/^byline_newsroom_test_collab_browser[a-z0-9_]*$/.test(name)) throw new Error("Refusing to reset a non-browser-test database.");
url.pathname = "/postgres";
const db = new pg.Client({ connectionString: url.toString() });
await db.connect();
try {
  await db.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await db.query(`CREATE DATABASE "${name}"`);
} finally {
  await db.end();
}

const paragraph = (text: string) => ({ type: "paragraph", version: 1, direction: "ltr", format: "", indent: 0, textFormat: 0, textStyle: "", children: [{ type: "text", version: 1, text, format: 0, detail: 0, mode: "normal", style: "" }] });

const { default: config } = await import("../src/payload.config");
const payload = await getPayload({ config });
try {
  await payload.db.migrate();
  const photo = await sharp(Buffer.from(
    '<svg width="800" height="800" xmlns="http://www.w3.org/2000/svg"><rect width="800" height="800" fill="#d5e0e4"/><circle cx="400" cy="310" r="150" fill="#2f5d6b"/><ellipse cx="400" cy="740" rx="280" ry="250" fill="#2f5d6b"/></svg>'
  )).jpeg().toBuffer();
  const media = await payload.create({
    collection: "media", data: { alt: "Fixture portrait", credit: "Byline fixture" },
    file: { name: "collab-portrait.jpg", data: photo, size: photo.length, mimetype: "image/jpeg" }
  });
  const person = await payload.create({ collection: "people", data: { name: "Maya Torres", slug: "maya-torres", status: "active", portrait: media.id } });
  const accounts: Record<string, number> = {};
  for (const [handle, fullName, role, linkedPerson] of [
    ["maya", "Maya Torres", "editor", person.id],
    ["jordan", "Jordan Lee", "editor", null],
    ["sam", "Sam Rivera", "staff", null]
  ] as const) {
    const user = await payload.create({ collection: "users", data: {
      email: `${handle}@example.test`, password: "collab-fixture-password", name: fullName, role, linkedPerson, enabled: true
    } });
    accounts[handle] = user.id;
  }
  const story = await payload.create({ collection: "stories", draft: true, data: {
    headline: "Council approves the new library budget",
    deck: "The vote was 5-2 after an hour of public comment.",
    body: { root: { type: "root", version: 1, direction: "ltr", format: "", indent: 0, children: [
      paragraph("The city council approved next year's library budget on Tuesday night."),
      paragraph("Residents spoke for more than an hour before the vote."),
      paragraph("The new budget adds Sunday hours at the main branch.")
    ] } }
  } as never });
  // Sam reports the story, so may suggest changes to it but not write in it.
  const plans = await payload.find({ collection: "story-plans", where: { story: { equals: story.id } }, limit: 1, depth: 0 });
  if (plans.docs[0]) await payload.update({ collection: "story-plans", id: plans.docs[0].id, data: { editor: accounts.maya! } as never });
  await payload.create({ collection: "tasks", data: { title: "Photograph the branch", story: story.id, assignees: [accounts.sam!] } as never, user: { ...await payload.findByID({ collection: "users", id: accounts.maya! }), collection: "users" } as never });
  console.log(`Story ${story.id}: /admin/collections/stories/${story.id}`);
} finally {
  await payload.destroy();
}

process.exit(0);
