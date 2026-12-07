/**
 * Throwaway local fixture for browser-testing Assignments, Home's newsroom
 * block, Projects, Meetings, and forward planning on the Calendar (docs/newsroom-coordination.md). Refuses any database not named
 * byline_newsroom_test_assignments_browser*.
 *
 *   DATABASE_URL=postgres://localhost:5432/byline_newsroom_test_assignments_browser npx tsx scripts/seed-assignments-browser.ts
 *
 * Accounts (password `assignments-browser-123456`): editor@ (Gibson Bell),
 * caroline@, jeremy@, addyson@ (staff), all @example.test.
 */
import pg from "pg";
import { mkdir, rm } from "node:fs/promises";
import { getPayload } from "payload";

const database = new URL(process.env.DATABASE_URL ?? "postgres://localhost:5432/byline_newsroom_test_assignments_browser");
if (!/^byline_newsroom_test_assignments_browser[a-z0-9_]*$/.test(database.pathname.slice(1))) throw new Error("Refusing to reset a non-browser-test database.");
const admin = new URL(database);
admin.pathname = "/postgres";
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
await client.query(`DROP DATABASE IF EXISTS "${database.pathname.slice(1)}" WITH (FORCE)`);
await client.query(`CREATE DATABASE "${database.pathname.slice(1)}"`);
await client.end();
process.env.DATABASE_URL = database.toString();
process.env.PAYLOAD_SECRET = "assignments-browser-fixture-secret-0123456789";
process.env.BYLINE_DB_PUSH = "1";
delete process.env.BYLINE_GOOGLE_CLIENT_ID;
process.env.BYLINE_NEWSROOM_URL = process.env.BYLINE_NEWSROOM_URL ?? "http://localhost:3095";
for (const [key, dir] of [["BYLINE_MEDIA_LOCAL_DIR", "/private/tmp/byline-assignments-browser-media"], ["BYLINE_REPORTING_LOCAL_DIR", "/private/tmp/byline-assignments-browser-files"], ["BYLINE_PUBLICATION_MEDIA_DIR", "/private/tmp/byline-assignments-browser-publication"]] as const) {
  process.env[key] = dir;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
}
const { default: config } = await import("../src/payload.config");
const payload = await getPayload({ config });
const system = { overrideAccess: true as const, context: { bylineSystem: true } };
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const at = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

try {
  const password = "assignments-browser-123456";
  const account = async (key: string, name: string, role: "editor" | "staff", title = "Staff Writer") => {
    const person = (await payload.create({ collection: "people", data: { name, slug: `ab-${key}`, status: "active", newsroomRole: title } })).id;
    const user = await payload.create({ collection: "users", data: { name, email: `${key}@example.test`, password, role, enabled: true, linkedPerson: person } });
    return { ...user, person };
  };
  const editor = await account("editor", "Gibson Bell", "editor", "Editor-in-Chief");
  const caroline = await account("caroline", "Caroline Elrod", "staff");
  const jeremy = await account("jeremy", "Jeremy Lauten", "staff", "Sports Editor");
  const addyson = await account("addyson", "Addyson Reed", "staff", "Photographer");

  const news = (await payload.create({ collection: "sections", data: { name: "News", slug: "news" } })).id;
  const sports = (await payload.create({ collection: "sections", data: { name: "Sports", slug: "sports" } })).id;

  const story = async (headline: string, section: number, writers: Array<{ id: number; person: number }>, workflow: string, deadline: number | null) => {
    const id = (await payload.create({ collection: "stories", draft: true, ...system, data: { headline, section, contributors: writers.map((writer) => writer.person) } as never })).id;
    const plan = (await payload.find({ collection: "story-plans", where: { story: { equals: id } }, limit: 1, overrideAccess: true })).docs[0]!;
    await payload.update({ collection: "story-plans", id: plan.id, ...system, data: { workflow, editor: editor.id, createdBy: writers[0]?.id ?? editor.id, deadline: deadline === null ? null : day(deadline) } as never });
    return id;
  };

  const canteen = await story("Canteen could return next semester", news, [caroline], "reporting", 4);
  const rivalry = await story("Patriot Games", sports, [jeremy], "writing", -2);
  await story("Sidewalk project", news, [], "pitch", 9);
  await story("Band takes state", news, [addyson], "ready", 1);

  await payload.create({ collection: "appointments", data: { story: canteen, title: "Principal Smith follow-up", kind: "interview", status: "confirmed", scheduleMode: "exact", startAt: at(20), endAt: at(20.5), location: "Main office", assignees: [caroline.id] }, ...system } as never);
  await payload.create({ collection: "production-assignments", data: { story: canteen, title: "Exterior photo of the canteen", type: "photo", status: "needed", deadline: at(72) }, ...system } as never);
  await payload.create({ collection: "production-assignments", data: { story: rivalry, title: "Game-winning catch photo", type: "photo", status: "needed", deadline: at(-20), assignees: [addyson.id] }, ...system } as never);
  await payload.create({ collection: "tasks", data: { story: canteen, title: "Confirm regulation number", assignees: [caroline.id], due: at(30) }, ...system } as never);
  await payload.create({ collection: "tasks", data: { story: rivalry, title: "Get final stats from the coach", assignees: [jeremy.id], due: at(-30), priority: "high", blockedReason: "Coach hasn't sent the stat sheet" }, ...system } as never);
  await payload.create({ collection: "tasks", data: { title: "Order the new press passes", assignees: [editor.id], due: at(50), createdBy: editor.id }, ...system } as never);
  await payload.create({ collection: "tasks", data: { title: "Update the staff contact sheet", due: at(100), createdBy: editor.id }, ...system } as never);
  await payload.create({ collection: "tasks", data: { title: "Return the borrowed tripod", assignees: [addyson.id], acknowledgedBy: [addyson.id], due: at(-5), createdBy: addyson.id }, ...system } as never);
  await payload.create({ collection: "tasks", data: { title: "Clean the darkroom", assignees: [caroline.id], state: "completed", createdBy: editor.id }, ...system } as never);
  // Projects: an operations Project with milestones in every state and a decision log.
  const recruitment = (await payload.create({ collection: "collections", data: { name: "Spring staff recruitment", type: "operations", status: "active", lead: editor.id, members: [caroline.id], stories: [canteen], brief: "Grow the staff by six before the spring semester.", milestones: [
    { label: "Info session booked", day: day(-6), done: true, doneAt: at(-150), doneBy: caroline.id },
    { label: "Posters up in every hall", day: day(-1) },
    { label: "Applications close", day: day(10) }
  ], decisions: [{ text: "Hold the info session in the gym, not the library.", decidedBy: editor.id, decidedAt: at(-160) }] }, ...system } as never)).id;
  await payload.create({ collection: "tasks", data: { collection: recruitment, title: "Print 40 posters", assignees: [caroline.id], due: at(20), createdBy: editor.id }, ...system } as never);
  // Meetings: a weekly budget series, last week's held meeting with an open action item that carries forward.
  const meetingAt = (days: number, hour: number) => { const at = new Date(Date.now() + days * 86_400_000); at.setHours(hour, 0, 0, 0); return at.toISOString(); };
  const lastBudget = (await payload.create({ collection: "meetings", data: { title: "Weekly budget", series: "weekly-budget", startAt: meetingAt(-6, 15), endAt: meetingAt(-6, 16), location: "Room 214", status: "held", attendees: [editor.id, caroline.id, jeremy.id], notes: "Front: cafeteria prices. Sports brief holds a week.", decisions: [{ text: "Lead with the cafeteria prices story.", decidedBy: editor.id, decidedAt: at(-140) }], createdBy: editor.id }, ...system } as never)).id;
  await payload.create({ collection: "tasks", data: { meeting: lastBudget, title: "Get the cafeteria price list", assignees: [caroline.id], due: at(30), createdBy: editor.id }, ...system } as never);
  await payload.create({ collection: "tasks", data: { meeting: lastBudget, title: "Confirm the sports brief slot", assignees: [jeremy.id], state: "completed", createdBy: editor.id }, ...system } as never);
  await payload.create({ collection: "meetings", data: { title: "Weekly budget", series: "weekly-budget", startAt: meetingAt(1, 15), endAt: meetingAt(1, 16), location: "Room 214", status: "scheduled", attendees: [editor.id, caroline.id, jeremy.id], createdBy: editor.id }, ...system } as never);
  // Forward planning: school events in every state a plan can be in.
  const localAt = (days: number, hour: number) => { const at = new Date(Date.now() + days * 86_400_000); at.setHours(hour, 0, 0, 0); return at.toISOString(); };
  const event = async (title: string, days: number, hour: number, extra: Record<string, unknown> = {}) =>
    (await payload.create({ collection: "events", data: { title, slug: title.toLowerCase().replace(/[^a-z0-9]+/g, "-"), eventType: "School event", startAt: localAt(days, hour), endAt: localAt(days, hour + 2), location: "Main campus", eventStatus: "scheduled", _status: "published", ...extra }, ...system } as never)).id;
  const homecoming = await event("Homecoming game", 4, 19, { eventType: "Football" });
  await payload.create({ collection: "event-plans", data: { event: homecoming, decision: "cover", lead: jeremy.id, outputs: [{ kind: "preview", story: rivalry }, { kind: "photos", note: "Sideline pass from the AD" }, { kind: "recap" }], notes: "Press box opens at 6." }, ...system } as never);
  const pepRally = await event("Pep rally", 2, 14);
  await payload.create({ collection: "event-plans", data: { event: pepRally, decision: "undecided" }, ...system } as never);
  await event("Winter band concert", 6, 18, { eventType: "Arts" });
  const board = await event("School board meeting", 3, 18, { eventType: "Government" });
  await payload.create({ collection: "event-plans", data: { event: board, decision: "cover", lead: caroline.id, outputs: [{ kind: "recap", story: canteen }] }, ...system } as never);
  await payload.create({ collection: "appointments", data: { story: canteen, title: "Cover the board vote", kind: "event", status: "confirmed", scheduleMode: "exact", startAt: localAt(3, 18), endAt: localAt(3, 20), assignees: [caroline.id] }, ...system } as never);
  // The board moved its meeting after the plan was made.
  await payload.update({ collection: "events", id: board, data: { startAt: localAt(5, 18), endAt: localAt(5, 20) }, ...system } as never);
  const fair = await event("Science fair", 9, 9);
  await payload.create({ collection: "event-plans", data: { event: fair, decision: "cover", lead: addyson.id, outputs: [{ kind: "photos" }] }, ...system } as never);
  await payload.update({ collection: "events", id: fair, data: { eventStatus: "canceled" }, ...system } as never);
  await payload.create({ collection: "event-plans", data: { title: "Closed scrimmage vs. Abbeville", startAt: localAt(8, 16), endAt: localAt(8, 18), location: "Practice field", decision: "cover", lead: jeremy.id, outputs: [{ kind: "photos" }] }, ...system } as never);
  console.log(JSON.stringify({ canteen, rivalry, accounts: ["editor", "caroline", "jeremy", "addyson"].map((key) => `${key}@example.test`) }));
} finally {
  await payload.db.destroy?.();
}
process.exit(0);
