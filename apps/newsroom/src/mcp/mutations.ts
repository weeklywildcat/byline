import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { and, eq, gt, lt } from "drizzle-orm";
import { APIError } from "payload";
import type { ApplicationIdentity } from "../activity/attribution";
import { inTransaction } from "../db/locks";
import type { ScreenContext } from "../newsroom/screen-models";
import { digest, MCP_PUBLISH_SCOPE, MCP_REPORTING_SCOPE, MCP_MANAGE_SCOPE, MCP_POLLS_SCOPE, MCP_POLL_RESULTS_SCOPE, type AdvancedScope } from "./config";
import { mcpGrants, mcpOperations } from "./db";

export type McpAccess = { role?: ScreenContext["user"]["role"]; write: boolean; application?: ApplicationIdentity; grantId: string; accessHash: string; publishEnabled?: boolean; reportingEnabled?: boolean; manageEnabled?: boolean; pollsEnabled?: boolean; pollResultsEnabled?: boolean; eventsEnabled?: boolean };

const scopeFlag = {
  [MCP_PUBLISH_SCOPE]: "publishEnabled", [MCP_REPORTING_SCOPE]: "reportingEnabled",
  [MCP_MANAGE_SCOPE]: "manageEnabled", [MCP_POLLS_SCOPE]: "pollsEnabled", [MCP_POLL_RESULTS_SCOPE]: "pollResultsEnabled"
} as const satisfies Record<AdvancedScope, keyof McpAccess>;
export function hasCapability(access: McpAccess, scope: AdvancedScope) {
  return access.write && access[scopeFlag[scope]] === true;
}
const capabilityColumn = (scope: AdvancedScope) => mcpGrants[scopeFlag[scope]];

type MutationInput = { requestId: string };

/** Serialize against disconnect/refresh and commit the receipt and native
 * Payload changes together. A retry after a lost response returns only the
 * original IDs/revisions; a reused key with different input is a conflict. */
export async function mutate<T extends MutationInput>(
  ctx: ScreenContext, access: McpAccess, name: string, input: T,
  work: () => Promise<Record<string, unknown>>, capability?: AdvancedScope | AdvancedScope[]
) {
  const required = capability === undefined ? [] : Array.isArray(capability) ? capability : [capability];
  if (!access.write || required.some((scope) => !hasCapability(access, scope))) throw new APIError("Write access has not been granted.", 403);
  return inTransaction(ctx.req, async () => {
    const transactionID = await ctx.req.transactionID;
    const db = (ctx.req.payload.db as unknown as PostgresAdapter).sessions[String(transactionID)]?.db;
    if (!db) throw new Error("MCP mutations require a Payload database transaction.");
    const now = new Date();
    const [grant] = await db.select({ id: mcpGrants.id, expiresAt: mcpGrants.expiresAt })
      .from(mcpGrants).where(and(
        eq(mcpGrants.id, access.grantId), eq(mcpGrants.userId, Number(ctx.user.id)),
        eq(mcpGrants.writeEnabled, true), ...required.map((scope) => eq(capabilityColumn(scope), true)), eq(mcpGrants.accessHash, access.accessHash),
        gt(mcpGrants.accessExpiresAt, now), gt(mcpGrants.expiresAt, now)
      )).for("update");
    if (!grant) throw new APIError("This connection no longer has write access.", 403);
    const key = digest(JSON.stringify([grant.id, input.requestId]));
    const inputHash = digest(JSON.stringify([name, input]));
    const [receipt] = await db.select().from(mcpOperations).where(eq(mcpOperations.key, key));
    if (receipt) {
      if (receipt.inputHash !== inputHash) throw new APIError("That request ID was already used for a different operation.", 409);
      if (!receipt.result) throw new Error("Incomplete mutation receipt.");
      return { ...receipt.result, replayed: true };
    }
    await db.delete(mcpOperations).where(lt(mcpOperations.expiresAt, now));
    const result = await work();
    await db.insert(mcpOperations).values({ key, inputHash, result, expiresAt: grant.expiresAt });
    return { ...result, replayed: false };
  });
}
