import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { PayloadRequest } from "payload";
import { actorFor, attributionFor } from "../activity/attribution";
import { digest, mcpConfig } from "./config";
import { mcpEventDeliveries, mcpEventSubscriptions, mcpGrants } from "./db";
import type { StoryEventName } from "./events-catalog";

/** Called in the same transaction as the one authoritative activity row. */
export async function enqueueStoryEvent(req: PayloadRequest, name: StoryEventName, storyId: number, activityId: number, occurredAt: Date) {
  if (!mcpConfig()?.clients.some((client) => client.allowEvents)) return;
  const db = (req.payload.db as unknown as PostgresAdapter).sessions[String(await req.transactionID)]?.db;
  if (!db) throw new Error("MCP events require the activity transaction.");
  const now = new Date();
  const { application } = attributionFor(req);
  const actor = actorFor(req);
  const subscriptions = await db.select({ id: mcpEventSubscriptions.id, clientId: mcpGrants.clientId, userId: mcpGrants.userId })
    .from(mcpEventSubscriptions).innerJoin(mcpGrants, eq(mcpEventSubscriptions.grantId, mcpGrants.id))
    .where(and(eq(mcpEventSubscriptions.name, name), or(isNull(mcpEventSubscriptions.storyId), eq(mcpEventSubscriptions.storyId, storyId)),
      gt(mcpEventSubscriptions.expiresAt, now), gt(mcpGrants.expiresAt, now), eq(mcpGrants.eventsEnabled, true)))
    .for("key share", { of: mcpEventSubscriptions });
  // Don't send this app its own writes on behalf of the same user (automation feedback loops).
  const pending = subscriptions.filter((sub) => !application || sub.clientId !== application.id || sub.userId !== actor);
  if (pending.length) await db.insert(mcpEventDeliveries).values(pending.map((sub) => ({
    id: digest(JSON.stringify([sub.id, activityId])), subscriptionId: sub.id, storyId, occurredAt, nextAt: now
  }))).onConflictDoNothing();
}
