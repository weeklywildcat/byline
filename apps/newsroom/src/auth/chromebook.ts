/**
 * Advisory device detection only. The normal web platform cannot attest to
 * school ownership or management. Do not use this signal for access control
 * or to collect a device identity. It opts ChromeOS into last-input ergonomics;
 * actual pointer interaction (not this hint) selects the touch presentation.
 */
export function isChromebook(headers: Pick<Headers, "get">): boolean {
  const platform = headers.get("sec-ch-ua-platform")?.trim().replace(/^"|"$/g, "").toLowerCase();
  if (platform && platform !== "unknown") {
    // Chromium's low-entropy hint distinguishes ChromeOS from Android
    // laptops that can report the same legacy CrOS user-agent token.
    return platform === "chrome os" || platform === "chromium os" || platform === "chromeos";
  }
  // Older browsers or proxies may omit the hint. Match the OS token, not
  // hardware identifiers or the frozen ChromeOS version.
  return /\bCrOS\b/i.test(headers.get("user-agent") ?? "");
}
