import { getPayload } from "payload";
import sharp from "sharp";

const db = new URL(process.env.DATABASE_URL ?? "");
if (!/^\/byline_newsroom_test[a-z0-9_]*$/.test(db.pathname)) throw new Error("Use a dedicated test database.");

const { default: config } = await import("../../src/payload.config");
const payload = await getPayload({ config });
try {
  // One dedicated account with a real private Media preview for the welcome-back avatar test.
  const people = await payload.find({ collection: "people", where: { slug: { equals: "login-portrait-fixture" } }, limit: 1, depth: 0 });
  let portraitPerson = people.docs[0];
  if (!portraitPerson) {
    const bytes = await sharp({ create: { width: 800, height: 800, channels: 3, background: "#2b6593" } }).jpeg().toBuffer();
    const media = await payload.create({ collection: "media", data: { alt: "Login test portrait" },
      file: { data: bytes, mimetype: "image/jpeg", name: "login-portrait-fixture.jpg", size: bytes.length } });
    portraitPerson = await payload.create({ collection: "people", data: { name: "Parker Portrait", slug: "login-portrait-fixture", portrait: media.id, status: "active" } });
  }
  for (const [account, role, enabled, name] of [
    ["admin", "administrator", true, "Avery Admin"], ["staff", "staff", true, "Sam Staff"],
    ["disabled", "staff", false, "Dana Disabled"], ["other", "staff", true, "Olive Other"],
    ["portrait", "staff", true, "Parker Portrait"],
  ] as const) {
    const email = `${account}@weeklywildcat.com`;
    const existing = await payload.find({ collection: "users", where: { email: { equals: email } }, limit: 1 });
    const data = { name, email, role, enabled, password: "byline-browser-password", googleSubject: null, ...(account === "portrait" ? { linkedPerson: portraitPerson.id } : {}) };
    let user;
    if (existing.docs[0]) {
      const id = existing.docs[0].id;
      user = await payload.update({ collection: "users", id, data });
      await payload.db.updateOne({ collection: "users", id, data: { loginAttempts: 0, lockUntil: null } });
    } else {
      user = await payload.create({ collection: "users", data });
    }
    // These accounts test sign-in, not the first-run welcome (src/ui/onboarding): they have seen it.
    await payload.delete({ collection: "payload-preferences", where: { and: [{ key: { equals: "byline:onboarding:welcome:v1" } }, { "user.value": { equals: user.id } }] } });
    await payload.create({ collection: "payload-preferences", user: { ...user, collection: "users" }, data: { key: "byline:onboarding:welcome:v1", user: { relationTo: "users", value: user.id }, value: { schema: 1, status: "completed", finishedAt: new Date().toISOString(), acknowledgedRequestAt: null } } });
  }
} finally {
  await payload.destroy();
}

process.exit(0);
