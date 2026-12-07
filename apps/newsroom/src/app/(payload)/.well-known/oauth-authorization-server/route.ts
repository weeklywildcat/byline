import { mcpConfig } from "../../../../mcp/config";
import { authorizationMetadata, unavailable } from "../../../../mcp/http";

export const dynamic = "force-dynamic";
export function GET() {
  const settings = mcpConfig();
  return settings ? authorizationMetadata(settings) : unavailable();
}
