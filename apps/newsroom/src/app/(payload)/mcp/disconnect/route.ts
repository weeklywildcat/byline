import config from "@payload-config";
import { getPayload } from "payload";
import { mcpConfig } from "../../../../mcp/config";
import { disconnect, unavailable } from "../../../../mcp/http";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const settings = mcpConfig();
  const payload = await getPayload({ config });
  return settings ? disconnect(payload, request, settings, payload.config.routes.admin) : unavailable();
}
