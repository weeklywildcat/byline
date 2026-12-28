import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Chromium runs as itself: Playwright's "Desktop Chrome" says it is Windows, and then a Mac's undo key does nothing.
 *
 * Writing together in real browsers, with the real collaboration server
 * (docs/collaborative-writing.md#checking-it):
 *
 *   npm run test:collab:browser -w @byline/newsroom
 *
 * BYLINE_COLLAB_BROWSERS picks projects ("chromium,webkit,touch" by default).
 */
const database = new URL(process.env.BYLINE_COLLAB_BROWSER_DATABASE_URL ?? "postgres://localhost:5432/byline_newsroom_test_collab_browser");
if (!/^\/byline_newsroom_test_collab_browser[a-z0-9_]*$/.test(database.pathname)) {
  throw new Error("Collaboration browser tests require a disposable byline_newsroom_test_collab_browser database.");
}
const [port, collab] = [Number(process.env.BYLINE_COLLAB_BROWSER_PORT ?? 3028), Number(process.env.BYLINE_COLLAB_BROWSER_SOCKET_PORT ?? 3029)];
const url = `http://localhost:${port}`;
const chosen = (process.env.BYLINE_COLLAB_BROWSERS ?? "chromium,webkit,touch").split(",");
const projects: NonNullable<PlaywrightTestConfig["projects"]> = [
  { name: "chromium", use: { browserName: "chromium", viewport: { width: 1440, height: 900 }, channel: process.env.BYLINE_PLAYWRIGHT_CHANNEL || undefined } },
  { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  { name: "touch", use: { ...devices["iPhone 15"] } }
];
const env = {
  DATABASE_URL: database.toString(),
  PAYLOAD_SECRET: "collab-browser-fixture-secret-0123456789",
  BYLINE_DB_PUSH: "0",
  BYLINE_NEWSROOM_URL: url,
  BYLINE_COLLABORATION: "on",
  BYLINE_COLLAB_URL: `ws://localhost:${collab}/api/byline/collab`,
  BYLINE_COLLAB_PORT: String(collab),
  BYLINE_GOOGLE_CLIENT_ID: "",
  BYLINE_MEDIA_LOCAL_DIR: join(tmpdir(), "byline-collab-browser-media"),
  BYLINE_PUBLICATION_MEDIA_DIR: join(tmpdir(), "byline-collab-browser-publication"),
  NEXT_TELEMETRY_DISABLED: "1"
};

export default defineConfig({
  testDir: "tests/browser",
  testMatch: "collab.spec.ts",
  globalSetup: "./tests/browser/collab-setup.ts",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // Every test writes in a story of its own.
  fullyParallel: true,
  workers: Number(process.env.BYLINE_COLLAB_BROWSER_WORKERS ?? 3),
  use: { baseURL: url, actionTimeout: 15_000, screenshot: "only-on-failure", trace: "retain-on-failure" },
  projects: projects.filter((project) => chosen.includes(project.name!)),
  webServer: {
    // Seeded first, then both processes against the same fresh database.
    command: `node --import tsx scripts/seed-collab-browser.ts && { payload run scripts/collab-server.ts & next dev --port ${port}; kill $!; }`,
    cwd: import.meta.dirname,
    url: `${url}/admin/login`,
    timeout: 180_000,
    // A newsroom already running on that port, for working on these tests.
    reuseExistingServer: process.env.BYLINE_COLLAB_BROWSER_REUSE === "1",
    env
  }
});
