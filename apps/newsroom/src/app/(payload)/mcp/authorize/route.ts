import config from "@payload-config";
import { getPayload } from "payload";
import { mcpConfig } from "../../../../mcp/config";
import { beginAuthorization, finishAuthorization, unavailable } from "../../../../mcp/http";

export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const settings = mcpConfig();
  return settings ? beginAuthorization(request, settings, (await config).routes.admin) : unavailable();
}
export async function POST(request: Request) {
  const settings = mcpConfig();
  return settings ? finishAuthorization(await getPayload({ config }), request, settings) : unavailable();
}
