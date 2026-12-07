import { describe, expect, it, vi } from "vitest";

vi.mock("@payloadcms/next/withPayload", () => ({ withPayload: (config: unknown) => config }));

import nextConfig from "../next.config.mjs";

describe("MCP consent response headers", () => {
  it("preserves the browser Origin on consent forms without exposing OAuth query parameters", async () => {
    const rules = await nextConfig.headers!();
    const consent = rules.find((rule) => rule.source === "/admin/connected-apps");
    expect(consent?.headers).toEqual(expect.arrayContaining([
      { key: "Referrer-Policy", value: "strict-origin" },
      { key: "Cache-Control", value: "private, no-store" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }
    ]));
    const endpoints = rules.find((rule) => rule.source === "/mcp/:path*");
    expect(endpoints?.headers).toEqual(expect.arrayContaining([
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "private, no-store" },
      { key: "Content-Security-Policy", value: "frame-ancestors 'none'" }
    ]));
  });
});
