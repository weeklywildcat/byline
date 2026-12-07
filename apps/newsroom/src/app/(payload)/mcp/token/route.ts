import config from "@payload-config";
import { getPayload } from "payload";
import { mcpConfig } from "../../../../mcp/config";
import { exchangeToken, unavailable } from "../../../../mcp/http";

export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const settings = mcpConfig();
  return settings ? exchangeToken(await getPayload({ config }), request, settings) : unavailable();
}
