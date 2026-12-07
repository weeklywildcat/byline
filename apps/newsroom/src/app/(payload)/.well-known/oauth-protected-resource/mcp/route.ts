import { mcpConfig } from "../../../../../mcp/config";
import { resourceMetadata, unavailable } from "../../../../../mcp/http";

export const dynamic = "force-dynamic";
export function GET() {
  const settings = mcpConfig();
  return settings ? resourceMetadata(settings) : unavailable();
}
