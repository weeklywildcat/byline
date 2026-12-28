import { lockAccountChanges, requireOtherAdministrator } from "../newsroom/accounts";
import { APIError, type CollectionConfig, type PayloadRequest, type Where } from "payload";
import { administratorsOnly, administratorsOnlyField, atLeast, newsroomUser, relationId, requestUser, sameId } from "../access/user";
import { ROLE_OPTIONS } from "../domain/vocabulary";
import { passwordResetEmail, PASSWORD_RESET_EXPIRATION_MS } from "../domain/account-email";
import { emailBrand, emailDateline } from "../newsroom/email-brand";
import { formatAdminURL, parseCookies } from "payload/shared";
import { logicalBoundExpiry, revokeDeviceBinding } from "../auth/dbsc-endpoints";
import { lockRow } from "../db/locks";
import { drizzleFor } from "../publication-media/state";
import { sql } from "@payloadcms/db-postgres";

const selfOrAdministrator = ({ req, id }: { req: PayloadRequest; id?: number | string }) => {
  const user = requestUser(req);
  return Boolean(user && (atLeast(user, "administrator") || sameId(user.id, id)));
};

/**
 * Private sign-in accounts. A public byline is a `people` record; an account
 * points at its person through `linkedPerson`. Disabling or deleting an account
 * never touches people, so no historical byline can disappear.
 */
export const Users: CollectionConfig = {
  slug: "users",
  labels: { singular: "Account", plural: "Accounts" },
  auth: {
    useSessions: true,
    tokenExpiration: 7 * 24 * 60 * 60,
    maxLoginAttempts: 5,
    lockTime: 15 * 60 * 1000,
    cookies: { sameSite: "Lax", secure: process.env.NODE_ENV === "production" },
    // "Forgot password?" sends the Byline reset email. The link is built from the
    // configured server URL only, never the request's Host header.
    forgotPassword: {
      expiration: PASSWORD_RESET_EXPIRATION_MS,
      generateEmailSubject: () => passwordResetEmail({ resetUrl: "", email: "" }).subject,
      generateEmailHTML: async (args) => {
        const { req, token, user } = args ?? {};
        if (!req || !token) return "";
        const { config } = req.payload;
        const resetUrl = formatAdminURL({ adminRoute: config.routes.admin, path: `${config.admin.routes.reset}/${token}`, serverURL: config.serverURL });
        const account = (user ?? {}) as { email?: string | null; name?: string | null };
        return passwordResetEmail({ resetUrl, email: account.email ?? "", name: account.name, brand: await emailBrand(req.payload, req), dateline: emailDateline() }).html;
      }
    }
  },
  admin: {
    useAsTitle: "name",
    defaultColumns: ["name", "email", "role", "enabled"],
    group: false,
    hidden: ({ user }) => !atLeast(newsroomUser(user), "administrator")
  },
  access: {
    // Enabled accounts may use the newsroom; a disabled account is signed out everywhere.
    admin: ({ req }) => requestUser(req) !== null,
    // Colleagues' names are needed to assign work; private fields are restricted below.
    read: ({ req }) => requestUser(req) !== null,
    create: administratorsOnly,
    update: ({ req, id }) => selfOrAdministrator({ req, id }),
    delete: administratorsOnly,
    unlock: administratorsOnly
  },
  hooks: {
    beforeOperation: [async ({ operation, args, req, overrideAccess }) => {
      if (!overrideAccess && (operation === "update" || operation === "delete") && !("id" in args)) {
        throw new APIError("Change one sign-in account at a time.", 400);
      }
      if (operation === "create" || operation === "update" || operation === "delete") await lockAccountChanges(req);
      return args;
    }],
    // Bound sessions retain the existing UI session deadline, but ordinary
    // Payload refresh cannot mint a new bearer token for a bound session.
    me: [async ({ args, user }) => {
      const exp = await logicalBoundExpiry(args.req);
      if (exp !== undefined) return { exp, user };
    }],
    refresh: [async ({ args, user }) => {
      const exp = await logicalBoundExpiry(args.req);
      if (exp === undefined) return;
      const cookie = parseCookies(args.req.headers).get(`${args.req.payload.config.cookiePrefix}-token`);
      // Only return the existing cookie, never issue or extend it.
      if (!cookie) throw new APIError("Session expired.", 403);
      return { exp, user, refreshedToken: cookie, setCookie: false };
    }],
    afterLogout: [async ({ req }) => { await revokeDeviceBinding(req); }],
    beforeDelete: [async ({ req, id }) => {
      const account = await req.payload.findByID({ collection: "users", id, depth: 0, overrideAccess: true, req });
      if (account.role === "administrator" && account.enabled === true) await requireOtherAdministrator(req, id);
      await lockRow(req, "users", id);
      const db = await drizzleFor(req.payload, req);
      await db.execute(sql`delete from byline_passkeys where user_id = ${id}`);
      await db.execute(sql`delete from byline_dbsc_sessions where user_id = ${id}`);
      // A person's notifications go with their account (their inbox is private to them; nobody else reads it).
      await req.payload.db.deleteMany({ collection: "notifications", where: { recipient: { equals: id } }, req });
      await req.payload.db.deleteMany({ collection: "push-subscriptions", where: { user: { equals: id } }, req });
    }],
    beforeLogin: [
      ({ user }) => {
        if (user.enabled !== true) throw new APIError("This account is disabled.", 403);
      }
    ],
    beforeChange: [
      async ({ req, data, operation }) => {
        // The very first account is the newsroom's enabled administrator, whatever the form says.
        if (operation !== "create") return data;
        const { totalDocs } = await req.payload.count({ collection: "users", overrideAccess: true, req });
        if (totalDocs === 0) Object.assign(data, { role: "administrator", enabled: true });
        return data;
      },
      async ({ req, data, originalDoc, operation }) => {
        // One Person is one newsroom identity. Guests/alumni may have no account,
        // but normal auth never creates multiple accounts for the same Person.
        if (operation !== "create" && operation !== "update") return data;
        const person = data.linkedPerson !== undefined
          ? relationId(data.linkedPerson)
          : relationId(originalDoc?.linkedPerson);
        if (person === null) return data;
        const where: Where = originalDoc?.id
          ? { and: [{ linkedPerson: { equals: person } }, { id: { not_equals: originalDoc.id } }] }
          : { linkedPerson: { equals: person } };
        const existing = await req.payload.find({
          collection: "users",
          where,
          depth: 0,
          limit: 1,
          overrideAccess: true,
          req,
        });
        if (existing.totalDocs)
          throw new APIError("This Person already has a Byline sign-in account.", 409);
        return data;
      },
      async ({ req, data, originalDoc, operation }) => {
        // Never leave the newsroom without an enabled administrator.
        if (operation !== "update" || originalDoc?.role !== "administrator" || originalDoc?.enabled === false) return data;
        const demoted = (data.role !== undefined && data.role !== "administrator") || data.enabled === false;
        if (!demoted) return data;
        await requireOtherAdministrator(req, originalDoc.id);
        return data;
      }
    ]
  },
  fields: [
    { name: "name", type: "text", required: true, maxLength: 120 },
    {
      name: "role",
      type: "select",
      required: true,
      defaultValue: "staff",
      options: [...ROLE_OPTIONS],
      saveToJWT: true,
      access: { update: administratorsOnlyField, create: administratorsOnlyField }
    },
    {
      name: "enabled",
      type: "checkbox",
      defaultValue: true,
      index: true,
      admin: { description: "A disabled account cannot sign in. Its bylines and history stay." },
      access: { update: administratorsOnlyField, create: administratorsOnlyField }
    },
    {
      name: "linkedPerson",
      type: "relationship",
      relationTo: "people",
      admin: { description: "The public byline this account writes as." },
      access: { update: administratorsOnlyField, create: administratorsOnlyField }
    },
    {
      name: "googleSubject",
      type: "text",
      unique: true,
      index: true,
      admin: { readOnly: true, description: "Set on the first Google sign-in of an invited account." },
      access: { read: administratorsOnlyField, update: () => false, create: () => false }
    },
    {
      name: "discordUserId",
      type: "text",
      index: true,
      access: { read: ({ req, id }) => selfOrAdministrator({ req, id }), update: administratorsOnlyField, create: administratorsOnlyField }
    },
    {
      // Account metadata, not a UI preference: when an administrator last asked
      // for this account's welcome introduction to show again (People → Newsroom
      // access → Restart welcome tour). Whether the welcome was finished or
      // skipped is the account's own Payload Preference
      // (`byline:onboarding:welcome:v1`), which acknowledges this timestamp.
      name: "welcomeOnboardingRequestedAt",
      type: "date",
      admin: { hidden: true },
      access: { read: ({ req, id }) => selfOrAdministrator({ req, id }), update: administratorsOnlyField, create: () => false }
    },
    {
      name: "preferences",
      type: "group",
      access: { read: ({ req, id }) => selfOrAdministrator({ req, id }) },
      fields: [
        { name: "notifyAssignments", type: "checkbox", defaultValue: true, label: "Work assigned to me" },
        { name: "notifyAppointments", type: "checkbox", defaultValue: true, label: "Interviews and appointments" },
        { name: "notifyDigest", type: "checkbox", defaultValue: true, label: "Daily due-work digest" }
      ]
    }
  ]
};
