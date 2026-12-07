import config from "@payload-config";
import { getPayload } from "payload";
import { mcpConfig } from "../../../mcp/config";
import { handleMcp, unavailable } from "../../../mcp/http";

export const dynamic = "force-dynamic";
async function handle(request: Request) {
  const settings = mcpConfig();
  return settings ? handleMcp(await getPayload({ config }), request, settings) : unavailable();
}
export { handle as POST, handle as GET, handle as DELETE };
