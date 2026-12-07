import { describe, expect, it } from "vitest";
import { isChromebook } from "../src/auth/chromebook";

const reducedChromeOS = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 Chrome/157.0.0.0 Safari/537.36";

describe("advisory Chromebook detection", () => {
  it.each(['"Chrome OS"', '"Chromium OS"', '"ChromeOS"'])("recognizes %s without a device identifier", (platform) => {
    expect(isChromebook(new Headers({ "sec-ch-ua-platform": platform }))).toBe(true);
  });

  it("falls back to the ChromeOS token only when the platform hint is unavailable", () => {
    expect(isChromebook(new Headers({ "user-agent": reducedChromeOS }))).toBe(true);
    expect(isChromebook(new Headers({ "sec-ch-ua-platform": '"Unknown"', "user-agent": reducedChromeOS }))).toBe(true);
    expect(isChromebook(new Headers({ "user-agent": "Mozilla/5.0 (X11; CrOS aarch64 14541.0.0)" }))).toBe(true);
  });

  it.each(["Windows", "macOS", "iOS", "Linux", "Android"])("does not warn on %s even with a conflicting legacy token", (platform) => {
    expect(isChromebook(new Headers({ "sec-ch-ua-platform": `"${platform}"`, "user-agent": reducedChromeOS }))).toBe(false);
  });

  it("does not mistake regular Chrome, arbitrary tokens, or missing headers for ChromeOS", () => {
    expect(isChromebook(new Headers({ "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/157.0.0.0" }))).toBe(false);
    expect(isChromebook(new Headers({ "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/157.0.0.0" }))).toBe(false);
    expect(isChromebook(new Headers({ "user-agent": "NotCrOS" }))).toBe(false);
    expect(isChromebook(new Headers())).toBe(false);
  });
});
