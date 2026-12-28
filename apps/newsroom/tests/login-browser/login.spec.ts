import { expect, test, type Page } from "@playwright/test";
import { sign } from "node:crypto";

const staff = "staff@weeklywildcat.com";
const REMEMBERED = "byline:remembered-account:v1";
const buttonAccount = "other@weeklywildcat.com";
const password = "byline-browser-password";
const configured = process.env.BYLINE_LOGIN_GOOGLE_DISABLED !== "1";
const googleScript = "https://accounts.google.com/gsi/client";
const buttonChallenge = "/api/byline/auth/google/button";

test.beforeEach(async ({ page }) => {
  // Keep the redirect tests deterministic and off Google's real services.
  await page.route(googleScript, route => route.abort());
  // Even cold requests now render a photograph. Keep all browser tests off the
  // real image CDN (individual layout tests can override this route).
  await page.route("https://images.unsplash.com/**", route => route.fulfill({
    contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1400"><rect width="2400" height="1400" fill="#4a6"/></svg>',
  }));
});

async function mockGoogleButton(page: Page) {
  await page.unroute(googleScript);
  await page.route(googleScript, route => route.fulfill({
    contentType: "application/javascript",
    body: `
      let options;
      window.google = { accounts: { id: {
        initialize(value) { options = value; },
        renderButton(host, appearance) {
          if (options.ux_mode !== "popup" || !options.use_fedcm_for_button || appearance.size !== "large" ||
              appearance.type !== "standard" || appearance.width < 200) throw Error("Not personalizable");
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = "Continue as Staff";
          button.dataset.theme = appearance.theme;
          button.addEventListener("click", () => options.callback({ credential: window.bylineTestCredential }));
          host.append(button);
        }
      } } };
    `,
  }));
}

async function googleButton(page: Page, wrongNonce = false) {
  await mockGoogleButton(page);
  const response = page.waitForResponse(res => new URL(res.url()).pathname === buttonChallenge);
  await page.goto("/admin/login?redirect=%2Fadmin%2Fstories");
  const { nonce, state } = await (await response).json();
  expect(nonce).toMatch(/^[\w-]{43}$/);
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: "RS256", kid: "byline-playwright-key" });
  const claims = b64({
    iss: "https://accounts.google.com", aud: "byline-test.apps.googleusercontent.com",
    exp: now + 120, iat: now, hd: "weeklywildcat.com", email_verified: true,
    email: buttonAccount, sub: "button-subject", nonce: wrongNonce ? "other-browser" : nonce,
  });
  const jwt = `${header}.${claims}`;
  const credential = `${jwt}.${sign("sha256", Buffer.from(jwt), process.env.BYLINE_LOGIN_TEST_SIGNING_KEY!).toString("base64url")}`;
  await page.evaluate(credential => Object.assign(window, { bylineTestCredential: credential }), credential);
  await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
  await page.getByRole("button", { name: "Continue as Staff" }).click();
  return { state, credential };
}

/** Wait for the sign-in controls (they appear after the page has read what the browser remembers). */
async function ready(page: Page) {
  await expect(page.getByLabel("Email", { exact: true }).or(page.getByRole("button", { name: "Other sign-in options" }))
    .or(page.getByRole("button", { name: "Sign in with a passkey" })).first()).toBeVisible();
}

/** From the first screen to the email and password form, whichever way this configuration leads. */
async function usePassword(page: Page) {
  await ready(page);
  const email = page.getByLabel("Email", { exact: true });
  if (await email.isVisible()) return;
  await openOptions(page);
  await page.getByRole("button", { name: "Use email and password" }).click();
  await expect(email).toBeVisible();
}

async function openOptions(page: Page) {
  const toggle = page.getByRole("button", { name: "Other sign-in options" });
  if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
}

// Next.js keeps an empty role="alert" route announcer on every page; look only at the form's.
const alertBox = (page: Page) => page.locator('.byline-login [role="alert"]');

const remembered = (page: Page) => page.evaluate(key => JSON.parse(window.localStorage.getItem(key) ?? "null"), REMEMBERED);

async function signIn(page: Page, email: string, value: string) {
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(value);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

async function currentAccount(page: Page) {
  return page.evaluate(async () => (await (await fetch("/api/users/me")).json()).user);
}

async function signOut(page: Page) {
  expect(await page.evaluate(async () => (await fetch("/api/users/logout", { method: "POST" })).status)).toBe(200);
}

async function google(page: Page, mode: string) {
  await page.route(url => url.pathname === "/api/byline/auth/google", async route => {
    // Playwright only routes the first request of a redirect chain. Run the real
    // start endpoint, then simulate the provider's return instead of leaving localhost.
    const start = await route.fetch({ maxRedirects: 0 });
    expect(start.status()).toBe(303);
    const provider = new URL(start.headers().location);
    expect(provider.origin + provider.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const auth = provider.searchParams;
    expect(auth.get("scope")).toBe("openid email profile");
    expect(auth.get("hd")).toBe("weeklywildcat.com");
    expect(auth.get("response_type")).toBe("code");
    expect(auth.get("code_challenge_method")).toBe("S256");
    expect(auth.get("client_secret")).toBeNull();
    const nonce = auth.get("nonce");
    const challenge = auth.get("code_challenge");
    expect(nonce).toMatch(/^[\w-]{43}$/);
    expect(challenge).toMatch(/^[\w-]{43}$/);
    const callback = new URL(auth.get("redirect_uri")!);
    callback.searchParams.set("state", mode === "state" ? "0".repeat(43) : auth.get("state")!);
    callback.searchParams.set("code", Buffer.from(JSON.stringify({ nonce, challenge, mode })).toString("base64url"));
    await route.fulfill({ response: start, headers: { ...start.headers(), location: callback.href } });
  }, { times: 1 });
  await page.getByRole("link", { name: "Continue with Google" }).click();
}

test("the staff entrance opens Byline Home after sign-in", async ({ page, request }) => {
  // The first authenticated navigation cold-compiles the full Home route in
  // next dev. Give that navigation time without relaxing the other login checks.
  test.setTimeout(120_000);
  const root = await request.get("/", { maxRedirects: 0 });
  expect(root.status()).toBe(307);
  expect(root.headers().location).toBe("/admin");

  await page.goto("/");
  await expect(page).toHaveURL(/\/admin\/login(?:\?.*)?$/);
  await expect(page.getByRole("heading", { name: "Sign in to Byline" })).toBeAttached();
  await expect(page.getByRole("img", { name: "Weekly Wildcat" })).toBeVisible();
  await expect(page.getByText("School Chromebook privacy warning")).toHaveCount(0);
  await usePassword(page);
  await signIn(page, staff, password);
  await expect(page).toHaveURL(/\/admin$/, { timeout: 60_000 });
  expect(await currentAccount(page)).toMatchObject({ email: staff });

  await page.goto("/");
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
});

test.describe("Google configured", () => {
  test.skip(!configured);

  test("Google's button creates a native session and consumes the browser challenge", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 760 });
    const credential = await googleButton(page);
    await expect(page).toHaveURL(/\/admin\/stories$/);
    expect(await currentAccount(page)).toMatchObject({ email: buttonAccount, role: "staff" });
    expect((await page.context().cookies()).some(cookie => cookie.name === "byline-google-button")).toBe(false);
    await signOut(page);
    const replay = await page.evaluate(async credential => (await fetch("/api/byline/auth/google/button/credential", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(credential),
    })).status, credential);
    expect(replay).toBe(401);
  });

  test("rejects a signed button credential from a different browser challenge", async ({ page }) => {
    await googleButton(page, true);
    await expect(page.getByRole("alert").filter({ hasText: "Google sign-in didn’t complete" })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    // The redirect flow is the fallback, one quiet action away.
    await openOptions(page);
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveAttribute("href", /\/api\/byline\/auth\/google\?returnTo=/);
    expect(await currentAccount(page)).toBeNull();
  });

  test("does not issue or redeem button challenges for another origin", async ({ request }) => {
    for (const path of [buttonChallenge, `${buttonChallenge}/credential`]) {
      const result = await request.post(path, { headers: { Origin: "https://example.test" }, data: {} });
      expect(result.status()).toBe(403);
    }
  });

  for (const width of [375, 390, 820, 1366]) {
    test(`shows Google first and keeps keyboard access to the other methods at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 720 });
      await page.goto("/admin/login");
      await expect(page.getByRole("img", { name: "Weekly Wildcat" })).toBeVisible();
      const primary = page.getByRole("link", { name: "Continue with Google" });
      const toggle = page.getByRole("button", { name: "Other sign-in options" });
      await expect(primary).toBeVisible();
      await expect(page.getByText("Use your @weeklywildcat.com account.")).toBeVisible();
      await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Use email and password" })).toBeHidden();
      expect((await primary.boundingBox())!.y).toBeLessThan((await toggle.boundingBox())!.y);
      await page.keyboard.press("Tab");
      await expect(primary).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(toggle).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(toggle).toHaveAttribute("aria-expanded", "true");
      await page.keyboard.press("Tab");
      await expect(page.getByRole("button", { name: "Use email and password" })).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("Email", { exact: true })).toBeFocused();
      await expect(page.getByText("Ask a newsroom administrator", { exact: false })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });
  }

  test("keeps password controls on errors and signs an invited staff account in", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, "wrong-password");
    await expect(alertBox(page)).toContainText("Couldn’t sign in");
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff, role: "staff" });
  });

  test("rejects a disabled password account", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, "disabled@weeklywildcat.com", password);
    await expect(alertBox(page)).toContainText("Couldn’t sign in");
    expect(await currentAccount(page)).toBeNull();
  });

  test("an OAuth client configuration error leaves password sign-in usable", async ({ page }) => {
    await page.goto("/admin/login");
    await google(page, "invalid-client");
    await expect(page.getByText("Google sign-in didn’t complete.", { exact: false })).toBeVisible();
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
  });

  test("binds verified email, keeps the same subject bound and uses a normal revocable session", async ({ page }) => {
    await page.goto("/admin/login?redirect=https%3A%2F%2Fexample.test");
    await google(page, "verified");
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff, role: "staff" });
    const cookie = (await page.context().cookies()).find(c => c.name === "payload-token");
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
    await page.reload();
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
    await signOut(page);
    expect(await currentAccount(page)).toBeNull();
    // Restoring the old cookie cannot restore a logged-out session.
    await page.context().addCookies([cookie!]);
    expect(await currentAccount(page)).toBeNull();
    await page.context().clearCookies();

    await page.goto("/admin/login?redirect=%2Fadmin%2Fstories");
    await google(page, "bound");
    await expect(page).toHaveURL(/\/admin\/stories$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });

    await signOut(page);
    await page.goto("/admin/login");
    await google(page, "takeover");
    await expect(page.getByText("Google sign-in didn’t complete.", { exact: false })).toBeVisible();
    expect(await currentAccount(page)).toBeNull();
  });

  for (const mode of ["unknown", "disabled", "domain", "unverified", "signature", "expired", "audience", "issuer", "state", "nonce", "malformed-subject"]) {
    test(`rejects Google sign-in: ${mode}`, async ({ page }) => {
      await page.goto("/admin/login");
      await google(page, mode);
      const error = page.getByRole("alert").filter({ hasText: "Google sign-in didn’t complete" });
      await expect(error).toBeVisible();
      await expect(error).toBeFocused();
      await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
      expect(await currentAccount(page)).toBeNull();
    });
  }

  test("renders the attributed photo without sending either key to the browser", async ({ page }) => {
    await page.route("https://images.unsplash.com/**", route => route.fulfill({
      contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1400"/>',
    }));
    await expect(async () => {
      await page.goto("/admin/login");
      await expect(page.getByRole("link", { name: "Test Photographer" })).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole("link", { name: "Test Photographer" })).toHaveAttribute(
      "href", "https://unsplash.com/@fixture?utm_source=weekly_wildcat_cms&utm_medium=referral",
    );
    await expect(page.getByRole("link", { name: "Unsplash" })).toHaveAttribute(
      "href", "https://unsplash.com/photos/fixture?utm_source=weekly_wildcat_cms&utm_medium=referral",
    );
    expect(await page.content()).not.toMatch(/fixture-unsplash-private-key|fixture-google-secret/);
  });
});

test.describe("Google absent and Unsplash unavailable", () => {
  test.skip(configured);

  test("staff can sign in with a password after the photo API fails", async ({ page }) => {
    await page.goto("/admin/login");
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
    // The random-photo API is deliberately unavailable in this fixture, but
    // the first request must still have a real, attributed fallback photo.
    await expect(page.getByRole("link", { name: "Yoshi Takekawa" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Unsplash" })).toHaveAttribute("href",
      "https://unsplash.com/photos/4qKVQYOluDk?utm_source=weekly_wildcat_cms&utm_medium=referral");
    await expect(page.locator("aside img")).toHaveAttribute("data-loaded", "true");
    await expect(page.locator("aside")).toBeVisible();
    expect(await page.content()).not.toContain("fixture-unsplash-private-key");
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
  });

  test("a Google start request without usable configuration still offers password sign-in", async ({ page }) => {
    await page.goto("/api/byline/auth/google?returnTo=//example.test");
    await expect(page.getByText("Google sign-in didn’t complete.", { exact: false })).toBeVisible();
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
  });
});

// Chromium synthesizes its own UA client hints. Set the browser metadata as
// well as the legacy CrOS token rather than relying on an injected Sec- header.
async function emulateChromebook(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36",
    platform: "Linux x86_64",
    userAgentMetadata: {
      brands: [{ brand: "Chromium", version: "157" }],
      platform: "Chrome OS",
      platformVersion: "14541.0.0",
      architecture: "x86",
      model: "",
      mobile: false,
    },
  });
}

test.describe("Chromebook privacy", () => {
  test.beforeEach(async ({ page }) => { await emulateChromebook(page); });

  test("requires acknowledgment before showing either sign-in method and reminds staff after sign-in", async ({ page }) => {
    const googleRequests: string[] = [];
    page.on("request", request => {
      if (request.url() === googleScript || new URL(request.url()).pathname === buttonChallenge) googleRequests.push(request.url());
    });
    await page.goto("/admin/login");
    await expect(page.getByText("School Chromebook privacy warning")).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
    expect(googleRequests).toEqual([]);
    const proceed = page.getByRole("button", { name: "Acknowledge and continue" });
    await expect(proceed).toBeDisabled();
    await page.getByRole("checkbox", { name: /I understand the privacy risks/ }).check();
    await proceed.click();
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    // Chromebooks lead with email and password; Google is one quiet action away.
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
    if (configured) {
      await openOptions(page);
      await expect(page.getByRole("button", { name: "Use your Google account" })).toBeVisible();
    }
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("button", { name: "Chromebook privacy warning" })).toBeVisible();
    await signOut(page);
    await page.goto("/admin/login");
    await expect(proceed).toBeDisabled();
  });

  test("remembers a personal Chromebook across visits, but not across browser profiles", async ({ page, browser }) => {
    await page.goto("/admin/login");
    await page.getByRole("button", { name: "This is a personal Chromebook" }).click();
    await expect(page.getByRole("button", { name: "Show Chromebook privacy warning again" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("School Chromebook privacy warning")).toHaveCount(0);
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByRole("button", { name: "Chromebook privacy warning" })).toHaveCount(0);
    await signOut(page);
    await page.goto("/admin/login");
    const other = await browser.newContext();
    try {
      const otherPage = await other.newPage();
      await emulateChromebook(otherPage);
      await otherPage.route(googleScript, route => route.abort());
      await otherPage.goto(new URL("/admin/login", page.url()).href);
      await expect(otherPage.getByText("School Chromebook privacy warning")).toBeVisible();
    } finally {
      await other.close();
    }
    await page.getByRole("button", { name: "Show Chromebook privacy warning again" }).click();
    await expect(page.getByRole("button", { name: "Acknowledge and continue" })).toBeDisabled();
  });
});

test.describe("Modern personal-device sign-in", () => {
  test("registers, signs in, and removes a passkey using Chromium's virtual authenticator", async ({ page, context }) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
      protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true,
      isUserVerified: true, automaticPresenceSimulation: true,
    }});
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/security");
    await page.getByLabel("Passkey name").fill("Test virtual authenticator");
    await page.getByRole("button", { name: "Add passkey", exact: true }).click();
    await expect(page.getByText("Test virtual authenticator", { exact: true })).toBeVisible();
    await signOut(page);
    await page.goto("/admin/login");
    // The last sign-in was by password, so that leads; the passkey is one quiet action away.
    await expect(page.getByText("Welcome back, Sam.")).toBeVisible();
    await openOptions(page);
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
    expect(await remembered(page)).toMatchObject({ method: "passkey", email: staff, firstName: "Sam" });
    // Next time, the passkey leads.
    await signOut(page);
    await page.goto("/admin/login");
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL(/\/admin$/);
    await page.goto("/admin/security");
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Remove passkey", exact: true }).click();
    await expect(page.getByText("No passkeys registered.")).toBeVisible();
  });
});

test.describe("Chromebook Immediate UI", () => {
  test.beforeEach(async ({ page }) => { await emulateChromebook(page); });
  test("keeps the warning first, requests only passwords, and falls back on dismissal", async ({ page }) => {
    await page.addInitScript(({ email, password }) => {
      Object.defineProperty(window, "PasswordCredential", { configurable: true, value: class {} });
      Object.defineProperty(PublicKeyCredential, "getClientCapabilities", { configurable: true, value: async () => ({ immediateGet: true }) });
      let attempts = 0;
      Object.defineProperty(navigator.credentials, "get", { configurable: true, value: async (options: Record<string, unknown>) => {
        if (options.uiMode !== "immediate" || options.password !== true || options.publicKey) throw new Error("Unexpected credential request");
        if (attempts++ === 0) throw new DOMException("Dismissed", "NotAllowedError");
        return { type: "password", id: email, password };
      }});
    }, { email: staff, password });
    await page.goto("/admin/login");
    const quick = page.getByRole("button", { name: "Use saved password" });
    await expect(quick).toHaveCount(0);
    await page.getByRole("checkbox", { name: /I understand the privacy risks/ }).check();
    await page.getByRole("button", { name: "Acknowledge and continue" }).click();
    await expect(page.getByLabel("Email", { exact: true })).toBeVisible();
    await expect(quick).toBeHidden();
    await openOptions(page);
    await expect(quick).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
    await quick.click();
    await expect(page.getByLabel("Email", { exact: true })).toBeFocused();
    await expect(alertBox(page)).toHaveCount(0);
    await openOptions(page);
    await quick.click();
    await expect(page).toHaveURL(/\/admin$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
    expect(await remembered(page)).toMatchObject({ method: "saved-password", email: staff });
  });
});

async function accountMenu(page: Page, item: string) {
  // Next's development badge sits over the sidebar footer, so open the menu from the keyboard.
  await page.getByRole("button", { name: "Account: Sam Staff" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Sign out from the account menu, answering whether to keep this account saved on the device. */
async function signOutFromMenu(page: Page, choice: "Keep and sign out" | "Forget and sign out") {
  await accountMenu(page, "Sign out");
  const prompt = page.getByRole("alertdialog", { name: "Keep your account saved on this device?" });
  await expect(prompt).toBeVisible();
  await prompt.getByRole("button", { name: choice, exact: true }).click();
}

test.describe("Remembered account", () => {
  test("shows the authenticated account's profile picture while signed out and forgets it", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, "portrait@weeklywildcat.com", password);
    await expect(page).toHaveURL(/\/admin$/);
    const record = await remembered(page);
    expect(record).toMatchObject({ email: "portrait@weeklywildcat.com", avatar: expect.stringMatching(/^data:image\/(webp|png|jpeg);base64,/) });
    await signOut(page);
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: "Welcome back, Parker." })).toBeVisible();
    const image = page.locator('[data-slot="avatar-image"]');
    await expect(image).toBeVisible();
    await expect(image).toHaveAttribute("src", record.avatar);
    await expect.poll(() => image.evaluate(element => [(element as HTMLImageElement).naturalWidth, (element as HTMLImageElement).naturalHeight])).toEqual([144, 144]);
    await expect(page.locator('[data-slot="avatar-fallback"]')).toBeHidden();
    await page.getByRole("button", { name: "Not you?" }).click();
    await expect(image).toHaveCount(0);
    expect(await remembered(page)).toBeNull();
  });

  test("remembers the account that signed in, never what was typed, and greets it next time", async ({ page }) => {
    await page.goto("/admin/login?redirect=%2Fadmin%2Fstories");
    await expect(page.getByText(/Welcome/)).toHaveCount(0);
    await usePassword(page);
    // Case differences in the typed address do not matter; the stored email is the account's own.
    await signIn(page, "STAFF@WeeklyWildcat.com", password);
    await expect(page).toHaveURL(/\/admin\/stories$/);
    const record = await remembered(page);
    expect(record).toEqual({ version: 1, firstName: "Sam", initials: "SS", email: staff, method: "password", at: expect.any(Number) });
    expect(JSON.stringify(record)).not.toContain(password);
    expect(await page.evaluate(() => JSON.stringify(window.localStorage))).not.toMatch(/token|session|payload-token|secret/i);

    // Keeping the account when signing out keeps "welcome back".
    await signOutFromMenu(page, "Keep and sign out");
    await expect(page).toHaveURL(/\/admin\/login$/);
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(staff);
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(page.getByRole("button", { name: "Not you?" })).toBeVisible();
    // The password manager still sees an ordinary username and password pair.
    await expect(page.getByLabel("Email", { exact: true })).toHaveAttribute("autocomplete", "username");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
    expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");

    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin$/);
  });

  test("“Not you?” forgets the account and returns to the first-time screen", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await signOut(page);
    await page.goto("/admin/login");
    await page.getByRole("button", { name: "Not you?" }).click();
    await expect(page.getByText(/Welcome back/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Not you?" })).toHaveCount(0);
    expect(await remembered(page)).toBeNull();
    await page.reload();
    await expect(page.getByText(/Welcome back/)).toHaveCount(0);
    await ready(page);
  });

  test("signing out and forgetting clears the account; a normal sign-out keeps it", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await signOutFromMenu(page, "Forget and sign out");
    await expect(page).toHaveURL(/\/admin\/login$/);
    await ready(page);
    await expect(page.getByText(/Welcome back/)).toHaveCount(0);
    expect(await remembered(page)).toBeNull();
    expect(await currentAccount(page)).toBeNull();
  });

  test("a different account that signs in replaces the remembered one", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await signOut(page);
    await page.goto("/admin/login");
    await page.getByLabel("Email", { exact: true }).fill("other@weeklywildcat.com");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/admin$/);
    expect(await remembered(page)).toMatchObject({ email: "other@weeklywildcat.com", firstName: "Olive", initials: "OO" });
  });

  test("a failed sign-in leaves the remembered account as it was", async ({ page }) => {
    await page.goto("/admin/login");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    await signOut(page);
    await page.goto("/admin/login");
    const before = await remembered(page);
    await page.getByLabel("Password", { exact: true }).fill("wrong-password");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(alertBox(page)).toContainText("Couldn’t sign in");
    expect(await remembered(page)).toEqual(before);
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(staff);
  });

  test("turning remembering off keeps the next sign-in from being remembered", async ({ page }) => {
    await page.goto("/admin/login");
    await ready(page);
    const toggle = page.getByRole("checkbox", { name: "Remember me on this browser" });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
    expect(await remembered(page)).toBeNull();
    await signOut(page);
    await page.goto("/admin/login");
    await ready(page);
    await expect(page.getByText(/Welcome back/)).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Remember me on this browser" })).not.toBeChecked();
  });

  test("follows another tab's changes", async ({ page, context }) => {
    await page.goto("/admin/login");
    await ready(page);
    const other = await context.newPage();
    await other.route(googleScript, route => route.abort());
    await other.goto("/admin/login");
    await other.evaluate(key => window.localStorage.setItem(key, JSON.stringify({
      version: 1, firstName: "Sam", initials: "SS", email: "staff@weeklywildcat.com", method: "password", at: Date.now(),
    })), REMEMBERED);
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    await other.evaluate(key => window.localStorage.removeItem(key), REMEMBERED);
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toHaveCount(0);
  });

  test("ignores corrupted, stale and tampered records", async ({ page }) => {
    for (const record of ["{not json", JSON.stringify({ version: 1, firstName: "<img src=x onerror=alert(1)>", initials: "X", email: "a@b.test", method: "password", at: Date.now() }),
      JSON.stringify({ version: 1, firstName: "Sam", initials: "SS", email: staff, method: "password", at: Date.now() - 100 * 24 * 60 * 60 * 1000 })]) {
      await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [REMEMBERED, record]);
      await page.goto("/admin/login");
      await ready(page);
      await expect(page.getByText(/Welcome back/)).toHaveCount(0);
      await usePassword(page);
      await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
    }
  });

  test("falls back to email and password when the remembered method is not available", async ({ page }) => {
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [REMEMBERED, JSON.stringify({
      version: 1, firstName: "Sam", initials: "SS", email: staff, method: "passkey", at: Date.now() })]);
    await page.addInitScript(() => Object.defineProperty(window, "PublicKeyCredential", { configurable: true, value: undefined }));
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveValue(staff);
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
    await expect(alertBox(page)).toHaveCount(0);
  });

  test("a returning account whose last method was Google is led by Google", async ({ page }) => {
    test.skip(!configured);
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [REMEMBERED, JSON.stringify({
      version: 1, firstName: "Sam", initials: "SS", email: staff, method: "google", at: Date.now() })]);
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    await expect(page.getByRole("link", { name: "Continue with Google" })).toBeVisible();
    await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
    await openOptions(page);
    await expect(page.getByRole("button", { name: "Use email and password" })).toBeVisible();
  });

  test("signing in works when the browser blocks storage", async ({ page }) => {
    await page.addInitScript(() => {
      for (const method of ["getItem", "setItem", "removeItem"] as const) {
        Object.defineProperty(Storage.prototype, method, { configurable: true, value() { throw new DOMException("Blocked", "SecurityError"); } });
      }
    });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("/admin/login?redirect=%2Fadmin%2Fstories");
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin\/stories$/);
    expect(await currentAccount(page)).toMatchObject({ email: staff });
    // Opening the bell proves the header has loaded, so anything it threw is in `errors`.
    await page.getByRole("button", { name: /^Notifications/ }).click();
    await expect(page.getByRole("button", { name: "Notification settings" })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("a protected page sends a signed-out visitor to sign in and back again", async ({ page }) => {
    await page.goto("/admin/stories?view=mine");
    await expect(page).toHaveURL(/\/admin\/login\?redirect=%2Fadmin%2Fstories%3Fview%3Dmine$/);
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin\/stories\?view=mine$/);
    expect(page.url()).not.toMatch(/Sam|staff@|weeklywildcat\.com/);
  });

  test.describe("Google", () => {
    test.skip(!configured);

    test("a redirect sign-in is remembered by the page that follows, with nothing personal in the URL", async ({ page }) => {
      await page.goto("/admin/login?redirect=%2Fadmin%2Fstories");
      await google(page, "verified");
      await expect(page).toHaveURL(/\/admin\/stories$/);
      expect(page.url()).toBe(new URL("/admin/stories", page.url()).href);
      await expect.poll(() => remembered(page)).toEqual({
        version: 1, firstName: "Sam", initials: "SS", email: staff, method: "google", at: expect.any(Number),
      });
      // The handoff cookie is spent.
      expect((await page.context().cookies()).some(cookie => /byline-signed-in/.test(cookie.name))).toBe(false);
      await signOut(page);
      await page.goto("/admin/login");
      await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    });

    test("a failed redirect sign-in remembers nothing", async ({ page }) => {
      await page.goto("/admin/login");
      await google(page, "unknown");
      await expect(page.getByText("Google sign-in didn’t complete.", { exact: false })).toBeVisible();
      expect(await remembered(page)).toBeNull();
      expect((await page.context().cookies()).some(cookie => /byline-signed-in/.test(cookie.name))).toBe(false);
    });

    test("the handoff cookie alone cannot make a visitor remembered", async ({ page }) => {
      await page.context().addCookies([{ name: "byline-signed-in", value: "google", url: "http://localhost:3013" }]);
      await page.goto("/admin/login");
      await ready(page);
      expect(await remembered(page)).toBeNull();
      await expect(page.getByText(/Welcome back/)).toHaveCount(0);
    });

    test("Google's button remembers the account the newsroom accepted", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 760 });
      await googleButton(page);
      await expect(page).toHaveURL(/\/admin\/stories$/);
      expect(await remembered(page)).toMatchObject({ email: buttonAccount, firstName: "Olive", method: "google" });
    });

    test("a rejected button credential remembers nothing", async ({ page }) => {
      await googleButton(page, true);
      await expect(page.getByRole("alert").filter({ hasText: "Google sign-in didn’t complete" })).toBeVisible();
      expect(await remembered(page)).toBeNull();
    });
  });
});

test.describe("Login layout", () => {
  async function photo(page: Page) {
    await page.route("https://images.unsplash.com/**", route => route.fulfill({
      contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="1400"><rect width="2400" height="1400" fill="#4a6"/></svg>',
    }));
  }
  const panel = (page: Page) => page.locator("aside");
  async function load(page: Page, size: { width: number; height: number }) {
    await page.setViewportSize(size);
    await expect(async () => {
      await page.goto("/admin/login");
      await expect(page.getByRole("link", { name: "Test Photographer" })).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 20_000 });
  }

  test("uses Google's outlined personalized button themes and follows appearance changes", async ({ page }) => {
    test.skip(!configured);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "dark" });
    await mockGoogleButton(page);
    await page.goto("/admin/login");
    const button = page.getByRole("button", { name: "Continue as Staff" });
    await expect(button).toBeVisible();
    await expect(button).toHaveAttribute("data-theme", "outline_dark");
    // The viewport does not resize when the system switches appearance.
    await page.emulateMedia({ colorScheme: "light" });
    await expect(button).toHaveAttribute("data-theme", "outline");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(button).toHaveAttribute("data-theme", "outline_dark");
    await expect(page.getByRole("link", { name: "Continue with Google" })).toHaveCount(0);
  });

  test.describe("with a photograph", () => {
    test.skip(!configured);

    for (const [name, size] of [["desktop", { width: 1440, height: 900 }], ["Chromebook", { width: 1366, height: 768 }], ["landscape tablet", { width: 1180, height: 820 }]] as const) {
      test(`splits the screen in half with an inset, rounded photograph on a ${name}`, async ({ page }) => {
        await photo(page);
        await load(page, size);
        const art = (await panel(page).boundingBox())!;
        expect(art.x).toBeGreaterThan(size.width / 2 - 2);
        expect(art.width).toBeGreaterThan(size.width / 2 - 20);
        expect(art.width).toBeLessThan(size.width / 2);
        expect(art.y).toBeGreaterThanOrEqual(12);
        expect(art.y).toBeLessThanOrEqual(16);
        expect(size.width - (art.x + art.width)).toBeGreaterThanOrEqual(12);
        expect(size.width - (art.x + art.width)).toBeLessThanOrEqual(16);
        expect(size.height - (art.y + art.height)).toBeGreaterThanOrEqual(12);
        expect(await panel(page).evaluate(element => getComputedStyle(element).borderTopLeftRadius)).toBe("16px");
        expect(await panel(page).locator("img").evaluate(element => getComputedStyle(element).objectFit)).toBe("cover");
        // The form is a plain column: no card, shadow or gradient around it.
        const content = page.locator(".byline-login-content");
        const box = (await content.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(300);
        expect(box.width).toBeLessThanOrEqual(380);
        expect(Math.abs(box.x + box.width / 2 - (size.width / 2 - 12 / 2) / 2)).toBeLessThan(size.width * 0.06);
        expect(Math.abs(box.y - (size.height - box.y - box.height))).toBeLessThan(4);
        expect(await content.evaluate(element => { const style = getComputedStyle(element); return [style.boxShadow, style.backgroundImage, style.backgroundColor]; }))
          .toEqual(["none", "none", "rgba(0, 0, 0, 0)"]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
      });
    }

    test.describe("high-density display", () => {
      test.use({ deviceScaleFactor: 2 });

      test("requests a sharp source sized for the cover crop", async ({ page }) => {
        await photo(page);
        await load(page, { width: 1440, height: 900 });
        const image = panel(page).locator("img");
        await expect(image).toHaveAttribute("data-loaded", "true");
        const currentSrc = () => image.evaluate(element => (element as HTMLImageElement).currentSrc);
        await expect.poll(currentSrc).toContain("https://images.unsplash.com/");
        const selected = new URL(await currentSrc());
        // The cover crop wants ~2700 pixels here; the largest offered is 2560, at a modest quality.
        expect(Number(selected.searchParams.get("w"))).toBe(2560);
        expect(selected.searchParams.get("q")).toBe("75");
        expect(selected.searchParams.get("ixid")).toBe("byline-fixture");
      });
    });

    test("attributes the photograph legibly in its lower-right corner", async ({ page }) => {
      await photo(page);
      await load(page, { width: 1440, height: 900 });
      const art = (await panel(page).boundingBox())!;
      const credit = (await page.locator(".byline-login-credit").boundingBox())!;
      expect(art.x + art.width - (credit.x + credit.width)).toBeLessThanOrEqual(16);
      expect(art.y + art.height - (credit.y + credit.height)).toBeLessThanOrEqual(16);
      await expect(page.getByRole("link", { name: "Test Photographer" })).toHaveAttribute("rel", "noopener noreferrer");
      expect(await page.locator(".byline-login-credit").evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(12);
      expect(await page.content()).not.toMatch(/fixture-unsplash-private-key|fixture-google-secret/);
    });

    test("keeps working, on a neutral panel, when the photograph fails to load", async ({ page }) => {
      await page.route("https://images.unsplash.com/**", route => route.abort());
      await load(page, { width: 1440, height: 900 });
      await expect(panel(page)).toBeVisible();
      await expect(panel(page).locator("img")).toHaveCount(0);
      await usePassword(page);
      await signIn(page, staff, password);
      await expect(page).toHaveURL(/\/admin$/);
    });

    for (const [name, size] of [["portrait tablet", { width: 820, height: 1180 }], ["large portrait tablet", { width: 1024, height: 1366 }], ["phone", { width: 390, height: 844 }], ["small phone", { width: 320, height: 568 }]] as const) {
      test(`hides the photograph, and never requests it, on a ${name}`, async ({ page }) => {
        const requests: string[] = [];
        page.on("request", request => { if (new URL(request.url()).hostname === "images.unsplash.com") requests.push(request.url()); });
        await photo(page);
        await page.setViewportSize(size);
        // The first response includes a fallback or rotating photo, but a
        // hidden panel must not send a request for either one.
        await page.goto("/admin/login");
        await expect(panel(page).locator("picture source")).toBeAttached();
        await ready(page);
        // The browser has chosen its image by the time the <img> is complete; here it must be the blank placeholder.
        const image = panel(page).locator("picture img");
        await expect.poll(() => image.evaluate((element: HTMLImageElement) => element.complete)).toBe(true);
        expect(await image.evaluate((element: HTMLImageElement) => element.currentSrc)).toMatch(/^data:/);
        await expect(panel(page)).toBeHidden();
        await expect(page.getByRole("link", { name: "Unsplash" })).toBeHidden();
        expect(requests).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
        const box = (await page.locator(".byline-login-content").boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(16);
        expect(box.x + box.width).toBeLessThanOrEqual(size.width - 16);
      });
    }

    test("shows the photograph when a phone turns to landscape tablet width, and only then", async ({ page }) => {
      await photo(page);
      await load(page, { width: 1180, height: 820 });
      await expect(panel(page)).toBeVisible();
      await page.setViewportSize({ width: 820, height: 1180 });
      await expect(panel(page)).toBeHidden();
    });
  });

  test("keeps the form reachable on a short screen and at high zoom", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 420 });
    await page.goto("/admin/login");
    await usePassword(page);
    const submit = page.getByRole("button", { name: "Sign in", exact: true });
    await submit.scrollIntoViewIfNeeded();
    await expect(submit).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.evaluate(() => { document.documentElement.style.fontSize = "32px"; });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1280);
  });

  test("uses comfortable touch-sized controls", async ({ page }) => {
    // Measure settled controls, not ones mid-fade.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/admin/login");
    await usePassword(page);
    for (const locator of [page.getByLabel("Email", { exact: true }), page.getByLabel("Password", { exact: true }), page.getByRole("button", { name: "Sign in", exact: true })]) {
      // Layout can land a hair under a whole pixel (43.99998), so round first.
      expect(Math.round((await locator.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    }
    expect((await page.getByRole("button", { name: "Sign in", exact: true }).boundingBox())!.height).toBeLessThanOrEqual(48);
  });

  test("sizes the returning-user avatar and primary action", async ({ page }) => {
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [REMEMBERED, JSON.stringify({
      version: 1, firstName: "Sam", initials: "SS", email: staff, method: "password", at: Date.now() })]);
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    // Layout size, unaffected by the avatar's brief scale-in.
    expect(await page.locator('[data-slot="avatar"]').evaluate(element => [(element as HTMLElement).offsetWidth, (element as HTMLElement).offsetHeight])).toEqual([72, 72]);
    expect(await page.locator('[data-slot="avatar-fallback"]').textContent()).toBe("SS");
    const action = (await page.getByRole("button", { name: "Sign in", exact: true }).boundingBox())!;
    expect(Math.round(action.height)).toBeGreaterThanOrEqual(44);
    expect(action.height).toBeLessThanOrEqual(48);
  });

  test("follows the system's light and dark appearance", async ({ page }) => {
    // Computed colours may be oklch(); let a canvas resolve them to sRGB.
    const rgb = (selector: string, property: "backgroundColor" | "color") => page.locator(selector).first().evaluate((element, key) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = getComputedStyle(element)[key];
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data.slice(0, 3));
    }, property);
    const background = () => rgb(".byline-login", "backgroundColor");
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/admin/login");
    await ready(page);
    expect(Math.min(...await background())).toBeGreaterThan(240);
    await page.emulateMedia({ colorScheme: "dark" });
    expect(Math.max(...await background())).toBeLessThan(40);
    expect(Math.max(...await rgb(".byline-login-hint", "color"))).toBeGreaterThan(140);
    await usePassword(page);
    await signIn(page, staff, password);
    await expect(page).toHaveURL(/\/admin$/);
  });

  test("does not animate when the system asks for reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/admin/login");
    await ready(page);
    const motion = (selector: string) => page.locator(selector).evaluate(element => {
      const style = getComputedStyle(element);
      return { name: style.animationName, duration: parseFloat(style.animationDuration), transition: Math.max(...style.transitionDuration.split(",").map(parseFloat)) };
    });
    expect((await motion(".byline-login-flow")).name).toBe("none");
    expect((await motion("#byline-other-options")).transition).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const entrance = await motion(".byline-login-flow");
    expect(entrance.name).not.toBe("none");
    expect(entrance.duration).toBeGreaterThanOrEqual(0.15);
    expect(entrance.duration).toBeLessThanOrEqual(0.2);
    expect((await motion("#byline-other-options")).transition).toBeLessThanOrEqual(0.2);
  });

  test("is fully usable from the keyboard", async ({ page }) => {
    await page.addInitScript(([key, value]) => window.localStorage.setItem(key!, value!), [REMEMBERED, JSON.stringify({
      version: 1, firstName: "Sam", initials: "SS", email: staff, method: "password", at: Date.now() })]);
    await page.goto("/admin/login");
    await expect(page.getByRole("heading", { name: "Welcome back, Sam." })).toBeVisible();
    const order = ["Email", "Password", "Sign in", "Other sign-in options", "Not you?"];
    for (const name of order) {
      await page.keyboard.press("Tab");
      const focused = await page.evaluate(() => {
        const element = document.activeElement as HTMLInputElement;
        const label = element.labels?.[0]?.textContent ?? element.textContent ?? "";
        return { label: label.trim(), ring: getComputedStyle(element).boxShadow + getComputedStyle(element).outlineStyle };
      });
      expect(focused.label).toBe(name);
      expect(focused.ring).not.toBe("nonenone");
    }
  });
});
