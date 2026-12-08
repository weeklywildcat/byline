import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import type { PayloadRequest } from "payload";
import { actorFor, attributionFor } from "../activity/attribution";
import { digest, mcpConfig } from "./config";
import { mcpEventDeliveries, mcpEventSubscriptions, mcpGrants } from "./db";
import type { EventName } from "./events-catalog";

/** Called in the same transaction as the authoritative activity row or native mutation. */
export async function enqueueEvent(req: PayloadRequest, name: EventName, resourceId: number, occurrenceId: string | number, occurredAt: Date, assigneeIds?: readonly number[]) {
  if (!mcpConfig()?.clients.some((client) => client.allowEvents)) return;
  const db = (req.payload.db as unknown as PostgresAdapter).sessions[String(await req.transactionID)]?.db;
  if (!db) throw new Error("MCP events require the activity transaction.");
  const now = new Date();
  const { application } = attributionFor(req);
  const actor = actorFor(req);
  const subscriptions = await db.select({ id: mcpEventSubscriptions.id, clientId: mcpGrants.clientId, userId: mcpGrants.userId, assignedToMe: mcpEventSubscriptions.assignedToMe })
    .from(mcpEventSubscriptions).innerJoin(mcpGrants, eq(mcpEventSubscriptions.grantId, mcpGrants.id))
    .where(and(eq(mcpEventSubscriptions.name, name), or(isNull(mcpEventSubscriptions.resourceId), eq(mcpEventSubscriptions.resourceId, resourceId)),
      gt(mcpEventSubscriptions.expiresAt, now), gt(mcpGrants.expiresAt, now), eq(mcpGrants.eventsEnabled, true)))
    .for("key share", { of: mcpEventSubscriptions });
  // Don't send this app its own writes on behalf of the same user (automation feedback loops).
  const pending = subscriptions.filter((sub) => (!sub.assignedToMe || assigneeIds?.includes(sub.userId)) && (!application || sub.clientId !== application.id || sub.userId !== actor));
  if (pending.length) await db.insert(mcpEventDeliveries).values(pending.map((sub) => ({
    id: digest(JSON.stringify([sub.id, occurrenceId])), subscriptionId: sub.id, resourceId, occurredAt, nextAt: now
  }))).onConflictDoNothing();
}
