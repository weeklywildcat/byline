import { McpServer, ProtocolError } from "@modelcontextprotocol/server";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import { createLocalReq, type Payload, type PayloadRequest, type TaskConfig } from "payload";
import { z } from "zod";
import { relationIds, requestUser, sameId } from "../access/user";
import { scopeManages, scopeParticipates, storyScope } from "../access/story-context";
import { decryptSecret, encryptSecret } from "../analytics/crypto";
import { digest, mcpConfig, type McpConfig } from "./config";
import { mcpDb, mcpEventDeliveries, mcpEventSubscriptions, mcpGrants } from "./db";
import { eventCatalog, eventData, eventSpecs, isEventName, parseEventArguments, type EventName } from "./events-catalog";
import type { McpAccess } from "./mutations";
import { activeAccount, grantScopesAllowed } from "./oauth";
import type { ScreenContext } from "../newsroom/screen-models";
import { callbackUrl, sendWebhook, signedHeaders, signingKey, verifyCallback, type WebhookSender } from "./webhooks";

const DAY = 86_400_000;
const MAX_SUBSCRIPTIONS = 20;
const VERIFY_CACHE_MS = 15 * 60_000;
const MAX_ATTEMPTS = 6;
const key = () => process.env.BYLINE_INTEGRATIONS_SECRET ?? "";
// Keep the original IDs stable for first-slice subscriptions.
const subscriptionId = (grantId: string, name: string, resourceId: number | null, url: string, assignedToMe: boolean) =>
  digest(JSON.stringify(["byline-event-v1", grantId, name, resourceId, url, ...(assignedToMe ? ["assigned-to-me"] : [])]));
const destinationSchema = z.object({
  url: z.string(), secret: z.string(), verifiedAt: z.number(),
  previous: z.object({ secret: z.string(), until: z.number() }).optional()
});
type Destination = z.infer<typeof destinationSchema>;
const readDestination = (stored: unknown) => destinationSchema.parse(JSON.parse(decryptSecret(stored, key())));
const denied = () => new ProtocolError(-32001, "This connection cannot subscribe to these events.");
const badInput = () => new ProtocolError(-32602, "Invalid event name, arguments or webhook destination.");

async function canSeeStory(req: PayloadRequest, storyId: number) {
  const scope = await storyScope(req);
  if (!scopeManages(scope, storyId) && !scopeParticipates(scope, storyId)) return false;
  // Match the newsroom workspace's visibility, without reading story text.
  const result = await req.payload.find({ collection: "stories", where: { id: { equals: storyId } },
    req, overrideAccess: false, draft: true, depth: 0, limit: 1, select: { _status: true } });
  return result.docs.length > 0;
}

/** Check the real owning collection, including task/appointment/production
 * record ACLs (story access alone is not sufficient for private assignments). */
export async function canSeeEventResource(req: PayloadRequest, name: EventName, resourceId: number, assignedToMe: boolean) {
  const spec = eventSpecs[name];
  if (spec.resource === "story") return canSeeStory(req, resourceId);
  const query = { where: { id: { equals: resourceId } }, req, overrideAccess: false as const, depth: 0, limit: 1 };
  if (spec.resource === "task" || spec.resource === "appointment" || spec.resource === "production") {
    const collection = spec.resource === "task" ? "tasks" : spec.resource === "appointment" ? "appointments" : "production-assignments";
    const result = await req.payload.find({ collection, ...query, select: { assignees: true } });
    const row = result.docs[0];
    return !!row && (!assignedToMe || relationIds(row.assignees).some((id) => sameId(id, requestUser(req)?.id)));
  }
  const collection = spec.resource === "project" ? "collections" : spec.resource === "meeting" ? "meetings" : "event-plans";
  const result = await req.payload.find({ collection, ...query, select: { updatedAt: true } });
  return result.docs.length > 0;
}

const identitySchema = {
  name: z.string().max(64), arguments: z.record(z.string(), z.unknown()).default({}),
};
const deliverySchema = { mode: z.literal("webhook"), url: z.string().max(2048) };
const subscribeSchema = z.object({
  ...identitySchema, delivery: z.object({ ...deliverySchema, secret: z.string().max(120) }),
  cursor: z.null().optional(), ttlMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional()
});
const unsubscribeSchema = z.object({ ...identitySchema, delivery: z.object(deliverySchema) });

export function registerEventHandlers(server: McpServer, ctx: ScreenContext | null, access: McpAccess, send: WebhookSender = sendWebhook) {
  if (!access.eventsEnabled) return;
  server.server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().optional() }).optional() }, async (params) => {
    if (params?.cursor) throw badInput();
    return { events: eventCatalog };
  });

  function owner() {
    if (!ctx || !access.grantId || !access.accessHash || key().length < 32) throw denied();
    return ctx;
  }
  const grantWhere = (userId: number, now: Date) => and(eq(mcpGrants.id, access.grantId), eq(mcpGrants.userId, userId),
    eq(mcpGrants.eventsEnabled, true), eq(mcpGrants.accessHash, access.accessHash),
    gt(mcpGrants.accessExpiresAt, now), gt(mcpGrants.expiresAt, now));

  server.server.setRequestHandler("events/subscribe", { params: subscribeSchema }, async (params) => {
    const context = owner();
    const { name, arguments: args, delivery } = params;
    if (!isEventName(name)) throw badInput();
    const filters = parseEventArguments(name, args);
    if (!filters) throw badInput();
    let url: string;
    try { url = callbackUrl(delivery.url).href; signingKey(delivery.secret); }
    catch { throw badInput(); }
    if (filters.resourceId !== null && !await canSeeEventResource(context.req, name, filters.resourceId, false)) throw denied();
    const db = mcpDb(context.req.payload);
    const id = subscriptionId(access.grantId, name, filters.resourceId, url, filters.assignedToMe);
    const now = new Date();
    const [grant] = await db.select().from(mcpGrants).where(grantWhere(Number(context.user.id), now));
    if (!grant) throw denied();
    const rows = await db.select().from(mcpEventSubscriptions).where(and(eq(mcpEventSubscriptions.grantId, grant.id), gt(mcpEventSubscriptions.expiresAt, now)));
    if (rows.length >= MAX_SUBSCRIPTIONS && !rows.some((row) => row.id === id)) throw new ProtocolError(-32602, "Subscription limit reached.");
    // Cache successful verification only for this grant, URL and signing key.
    // A key rotation must prove possession of the replacement key.
    let cachedAt = 0;
    for (const row of rows) {
      try {
        const destination = readDestination(row.destination);
        if (destination.url === url && destination.secret === delivery.secret) cachedAt = Math.max(cachedAt, destination.verifiedAt);
      } catch { /* invalid envelopes must be reverified, never used */ }
    }
    if (now.getTime() - cachedAt >= VERIFY_CACHE_MS) {
      try {
        if (!await verifyCallback(url, delivery.secret, id, send)) throw new Error("Verification failed");
        cachedAt = Date.now();
      } catch (error) {
        const timeout = error instanceof Error && (error.name === "AbortError" || error.message === "Callback timeout");
        throw new ProtocolError(-32015, "Callback endpoint verification failed.", { reason: timeout ? "timeout" : "challenge_failed" });
      }
    }
    // Serialize creation/refresh with revocation and other subscriptions; never
    // hold the DB lock across a network request.
    return db.transaction(async (tx) => {
      const currentTime = new Date();
      const [active] = await tx.select().from(mcpGrants).where(grantWhere(Number(context.user.id), currentTime)).for("update");
      if (!active) throw denied();
      await tx.delete(mcpEventSubscriptions).where(and(eq(mcpEventSubscriptions.grantId, active.id), lte(mcpEventSubscriptions.expiresAt, currentTime)));
      const activeRows = await tx.select({ id: mcpEventSubscriptions.id, destination: mcpEventSubscriptions.destination }).from(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.grantId, active.id));
      if (activeRows.length >= MAX_SUBSCRIPTIONS && !activeRows.some((row) => row.id === id)) throw new ProtocolError(-32602, "Subscription limit reached.");
      const expiresAt = new Date(Math.min(active.expiresAt.getTime(), currentTime.getTime() + Math.max(60_000, Math.min(params.ttlMs ?? DAY, DAY))));
      // Rotation must use the latest committed destination, not the snapshot
      // taken before the external challenge (another rotation may have won).
      let existing: Destination | undefined;
      const stored = activeRows.find((row) => row.id === id);
      if (stored) {
        try { existing = readDestination(stored.destination); } catch { /* already reverified */ }
      }
      const destination: Destination = { url, secret: delivery.secret, verifiedAt: cachedAt };
      if (existing?.secret && existing.secret !== delivery.secret) destination.previous = { secret: existing.secret, until: currentTime.getTime() + VERIFY_CACHE_MS };
      else if (existing?.previous && existing.previous.until > currentTime.getTime()) destination.previous = existing.previous;
      const encrypted = encryptSecret(JSON.stringify(destination), key());
      await tx.insert(mcpEventSubscriptions).values({ id, grantId: active.id, name, resourceId: filters.resourceId, assignedToMe: filters.assignedToMe, destination: encrypted, expiresAt })
        .onConflictDoUpdate({ target: mcpEventSubscriptions.id, set: { destination: encrypted, expiresAt } });
      return { id, refreshBefore: expiresAt.toISOString(), cursor: null, truncated: false };
    });
  });

  server.server.setRequestHandler("events/unsubscribe", { params: unsubscribeSchema }, async ({ name, arguments: args, delivery }) => {
    const context = owner();
    if (!isEventName(name)) throw badInput();
    const filters = parseEventArguments(name, args);
    if (!filters) throw badInput();
    let url: string;
    try { url = callbackUrl(delivery.url).href; } catch { throw badInput(); }
    const db = mcpDb(context.req.payload);
    await db.transaction(async (tx) => {
      const [grant] = await tx.select().from(mcpGrants).where(grantWhere(Number(context.user.id), new Date())).for("update");
      if (!grant) throw denied();
      await tx.delete(mcpEventSubscriptions).where(and(eq(mcpEventSubscriptions.id, subscriptionId(grant.id, name, filters.resourceId, url, filters.assignedToMe)), eq(mcpEventSubscriptions.grantId, grant.id)));
    });
    return {};
  });
}

/** Bounded outbox drain. A persisted lease survives crashes; duplicates can
 * occur after a lost acknowledgement, with the same event ID for deduplication. */
export async function deliverDueEvents(payload: Payload, config: McpConfig | null = mcpConfig(), send: WebhookSender = sendWebhook) {
  const db = mcpDb(payload);
  const now = new Date();
  await db.delete(mcpEventSubscriptions).where(lte(mcpEventSubscriptions.expiresAt, now));
  const due = await db.select({ id: mcpEventDeliveries.id }).from(mcpEventDeliveries).where(lte(mcpEventDeliveries.nextAt, now)).orderBy(mcpEventDeliveries.nextAt).limit(20);
  const discard = (id: string) => db.delete(mcpEventDeliveries).where(eq(mcpEventDeliveries.id, id));
  for (let i = 0; i < due.length; i += 4) await Promise.all(due.slice(i, i + 4).map(async ({ id }) => {
    const [delivery] = await db.update(mcpEventDeliveries).set({
      nextAt: new Date(Date.now() + 120_000), attempts: sql`${mcpEventDeliveries.attempts} + 1`
    }).where(and(eq(mcpEventDeliveries.id, id), lte(mcpEventDeliveries.nextAt, now))).returning();
    if (!delivery) return;
    if (delivery.attempts > MAX_ATTEMPTS) { await discard(id); return; }
    try {
      const [row] = await db.select({ sub: mcpEventSubscriptions, grant: mcpGrants }).from(mcpEventSubscriptions)
        .innerJoin(mcpGrants, eq(mcpEventSubscriptions.grantId, mcpGrants.id))
        .where(and(eq(mcpEventSubscriptions.id, delivery.subscriptionId), gt(mcpEventSubscriptions.expiresAt, new Date()),
          gt(mcpGrants.expiresAt, new Date()), eq(mcpGrants.eventsEnabled, true)));
      if (!row) { await discard(id); return; }
      const { sub, grant } = row;
      if (!grantScopesAllowed(config, grant.clientId, grant)) { await discard(id); return; }
      const user = await activeAccount(payload, grant.userId);
      if (!user) { await db.delete(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, sub.id)); return; }
      const req = await createLocalReq({ user }, payload);
      if (!isEventName(sub.name) || !await canSeeEventResource(req, sub.name, delivery.resourceId, sub.assignedToMe)) { await discard(id); return; }
      const [current] = await db.select().from(mcpEventSubscriptions)
        .where(and(eq(mcpEventSubscriptions.id, sub.id), gt(mcpEventSubscriptions.expiresAt, new Date())));
      if (!current) { await discard(id); return; }
      const destination = readDestination(current.destination);
      const body = JSON.stringify({ eventId: id, name: sub.name, timestamp: delivery.occurredAt.toISOString(), data: eventData(sub.name, delivery.resourceId), cursor: null });
      const secrets = [destination.secret, ...(destination.previous && destination.previous.until > Date.now() ? [destination.previous.secret] : [])];
      // Recheck after DNS/TLS, immediately before transmitting the event.
      const sameDestination = and(eq(mcpEventSubscriptions.id, sub.id), eq(mcpEventSubscriptions.destination, current.destination));
      const beforeSend = async () => {
        const [latest] = await db.select({ grant: mcpGrants }).from(mcpEventSubscriptions)
          .innerJoin(mcpGrants, eq(mcpEventSubscriptions.grantId, mcpGrants.id))
          .where(and(sameDestination, gt(mcpEventSubscriptions.expiresAt, new Date()),
            gt(mcpGrants.expiresAt, new Date()), eq(mcpGrants.eventsEnabled, true)));
        if (!latest || !grantScopesAllowed(config, latest.grant.clientId, latest.grant)) return false;
        const owner = await activeAccount(payload, latest.grant.userId);
        return !!owner && isEventName(sub.name) && await canSeeEventResource(await createLocalReq({ user: owner }, payload), sub.name, delivery.resourceId, sub.assignedToMe);
      };
      const response = await send(destination.url, signedHeaders(id, sub.id, body, secrets), body, { beforeSend });
      if (response.status === 410) {
        // A stale acknowledgement must not delete a refreshed/rotated subscription.
        const removed = await db.delete(mcpEventSubscriptions).where(sameDestination).returning({ id: mcpEventSubscriptions.id });
        if (removed.length) return;
      } else if ((response.status >= 200 && response.status < 300) || response.status === 413 || (response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status))) {
        await discard(id); return;
      }
    } catch { /* No URLs, secrets, response bodies or record data in logs. Retry below. */ }
    if (delivery.attempts >= MAX_ATTEMPTS) await discard(id);
    else await db.update(mcpEventDeliveries).set({ nextAt: new Date(Date.now() + Math.min(60 * 60_000, 60_000 * 2 ** (delivery.attempts - 1))) }).where(eq(mcpEventDeliveries.id, id));
  }));
}

export const deliverMcpEventsTask: TaskConfig = {
  slug: "deliver-mcp-events",
  label: "Deliver MCP events",
  schedule: [{ cron: "0 * * * * *", queue: "maintenance" }],
  concurrency: { key: () => "mcp-events", exclusive: true },
  handler: async ({ req }) => {
    await deliverDueEvents(req.payload);
    return { output: {} };
  }
};
