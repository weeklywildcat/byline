import { z } from "zod";
import type { McpConfig } from "./config";

const metadata = z.object({
  client_id: z.string(),
  redirect_uris: z.array(z.string().max(500)).min(1).max(10),
  grant_types: z.array(z.string()),
  response_types: z.array(z.string()),
  token_endpoint_auth_method: z.string().optional(),
  token_endpoint_auth_methods_supported: z.array(z.string()).optional()
});
const MAX_BYTES = 32 * 1024;
const cache = new Map<string, { expires: number; redirectUris: string[] }>();
const validRedirect = (value: string) => {
  try {
    const url = new URL(value);
    return url.origin === "https://chatgpt.com" && !url.username && !url.password && !url.hash;
  } catch { return false; }
};

/** Never dereference a client-supplied URL. Only the explicitly configured
 * ChatGPT document is fetched, without redirects, credentials or cookies. */
export async function resolveClient(config: McpConfig, id: string | null, fetcher: typeof fetch = fetch): Promise<McpConfig | null> {
  const client = config.clients.find((entry) => entry.id === id);
  if (!client?.metadataUrl) return config;
  const url = client.metadataUrl;
  let cached = cache.get(url);
  if (!cached || cached.expires <= Date.now()) {
    try {
      const response = await fetcher(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" }, cache: "no-store" });
      if (!response.ok || !response.body || Number(response.headers.get("content-length")) > MAX_BYTES) return null;
      const reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let size = 0, text = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) { await reader.cancel(); return null; }
        text += decoder.decode(value, { stream: true });
      }
      const doc = metadata.parse(JSON.parse(text + decoder.decode()));
      const methods = doc.token_endpoint_auth_methods_supported ?? [doc.token_endpoint_auth_method ?? "client_secret_basic"];
      if (doc.client_id !== url || !methods.includes("none") || !doc.grant_types.includes("authorization_code") ||
          !doc.grant_types.includes("refresh_token") || !doc.response_types.includes("code") || !doc.redirect_uris.every(validRedirect)) return null;
      cached = { expires: Date.now() + 5 * 60_000, redirectUris: doc.redirect_uris };
      if (cache.size >= 10) cache.clear();
      cache.set(url, cached);
    } catch { return null; }
  }
  return { ...config, clients: config.clients.map((entry) => entry === client ? { ...entry, redirectUris: cached!.redirectUris } : entry) };
}
