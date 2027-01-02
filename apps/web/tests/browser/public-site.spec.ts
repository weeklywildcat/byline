import { expect, test, type Browser, type Page } from "@playwright/test";

const ARTICLE_PATH = "/2026/08/20/news/weekly-wildcat-fixture-story/";
const PUBLIC_ORIGIN = process.env.BYLINE_BROWSER_ORIGIN || `http://127.0.0.1:${process.env.BYLINE_BROWSER_PORT || "4173"}`;

test.beforeEach(async ({ context }) => {
  // These checks exercise our site, independent of third-party analytics.
  await context.route(/https:\/\/[^/]+\.clarity\.ms\//, (route) => route.fulfill({ body: "", contentType: "application/javascript" }));
});

function collectBrowserErrors(page: Page) {
  const errors: string[] = [];

  page.on("pageerror", (error) => {
    errors.push(`pageerror: ${error.message}`);
  });
  page.on("console", (message) => {
    const sourceUrl = message.location().url;
    // Chromium only reports NotSameOrigin for a cross-origin request that the
    // other site's Cross-Origin-Resource-Policy refused, so it can never come
    // from a resource this site serves. In the fixture build that is the
    // third-party analytics script's follow-on requests, which succeed or are
    // blocked depending on the network the run happens to have.
    const isBlockedThirdPartyRequest = message.text().includes("ERR_BLOCKED_BY_RESPONSE.NotSameOrigin");
    const isExpectedFixtureNetworkNoise =
      sourceUrl.includes("clarity.ms/tag/") ||
      isBlockedThirdPartyRequest;

    // The fixture's third-party analytics script is not part
    // of this browser contract. Keep those known network failures out of the
    // uncaught-error signal while still failing on application errors and
    // unexpected missing local resources.
    if (message.type() === "error" && !isExpectedFixtureNetworkNoise) {
      errors.push(`console.error: ${message.text()}`);
    }
  });

  return errors;
}

async function expectNoBrowserErrors(errors: string[]) {
  expect(errors, errors.join("\n")).toEqual([]);
}

async function openWithoutJavaScript(browser: Browser, route: string) {
  const context = await browser.newContext({
    baseURL: PUBLIC_ORIGIN,
    javaScriptEnabled: false,
    viewport: { width: 1280, height: 900 }
  });
  const page = await context.newPage();
  await page.goto(route, { waitUntil: "domcontentloaded" });

  return { context, page };
}

test.describe("public Astro site", () => {
  test("desktop homepage sets The Latest beside the lead", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const response = await page.goto("/", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.locator(".site-header")).toBeVisible();
    await expect(page.locator("[data-homepage-top-stories]")).toBeVisible();
    await expect(page.locator(".live-lead")).toContainText("Weekly Wildcat fixture story");
    await expect(page.locator(".top-stories-left-rail")).toHaveCount(0);
    await expect(page.locator(".top-stories-rail")).toBeVisible();
    // The fixture's fourth story is already placed in More, so Latest skips it.
    await expect(page.locator(".right-now-list .home-story")).toContainText([
      "Weekly Wildcat latest fixture story",
      "Weekly Wildcat browser fixture three"
    ]);
    await expect(page.locator(".more-weekly .home-story").filter({ hasText: "Weekly Wildcat browser fixture four" })).toHaveCount(1);

    const layout = page.locator("[data-homepage-top-stories]");
    const directChildren = await layout.locator(":scope > *").evaluateAll((elements) => elements.map((element) => ({
      className: element.className,
      tagName: element.tagName
    })));
    expect(directChildren[0]?.className).toContain("live-lead");
    expect(directChildren.filter((child) => child.className.includes("live-lead"))).toHaveLength(1);
    expect(directChildren.some((child) => child.tagName === "ASTRO-ISLAND")).toBe(false);

    const lead = await page.locator(".live-lead").boundingBox();
    const latest = await page.locator(".top-stories-rail").boundingBox();

    expect(lead).toBeTruthy();
    expect(latest).toBeTruthy();
    expect(Math.abs(latest!.y - lead!.y)).toBeLessThanOrEqual(1);
    expect(latest!.x).toBeGreaterThanOrEqual(lead!.x + lead!.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    // The fixture lead has no photo. With one, the headline runs across the page
    // and the photo shares the row below with The Latest.
    await page.locator(".live-lead .home-story-lead").evaluate((card) => {
      card.classList.remove("home-story-no-image");
      const link = document.createElement("a");
      link.className = "home-story-image";
      link.append(document.createElement("img"));
      card.prepend(link);
    });
    const headline = await page.locator(".live-lead .home-story-body").boundingBox();
    const photo = await page.locator(".live-lead .home-story-image").boundingBox();
    const rail = await page.locator(".top-stories-rail").boundingBox();
    expect(headline!.width).toBeGreaterThan(photo!.width);
    expect(photo!.y).toBeGreaterThanOrEqual(headline!.y + headline!.height);
    expect(Math.abs(rail!.y - photo!.y)).toBeLessThanOrEqual(1);
    expect(rail!.x).toBeGreaterThanOrEqual(photo!.x + photo!.width);

    await expectNoBrowserErrors(errors);
  });

  test("homepage header stays whole while the page scrolls", async ({ page }) => {
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await page.evaluate(() => window.scrollTo(0, 900));
    await expect(page.locator(".site-header")).toHaveClass(/is-stuck/);
    for (const part of [".masthead-logo", ".section-nav", ".header-tools"]) {
      await expect(page.locator(`.site-header ${part}`)).toBeInViewport({ ratio: 0.99 });
    }
    // It slims down once pinned, without moving the page below it.
    await expect(async () => {
      const bar = await page.locator(".site-header").boundingBox();
      expect(bar!.y + bar!.height).toBeLessThanOrEqual(56);
    }).toPass();
  });

  test.describe("homepage mobile", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("stacks the primary content without horizontal overflow", async ({ page }) => {
      const errors = collectBrowserErrors(page);
      const response = await page.goto("/", { waitUntil: "domcontentloaded" });

      expect(response?.status()).toBe(200);
      await expect(page.locator(".live-lead .home-story-lead h2 a")).toBeVisible();
      await expect(page.locator(".top-stories-rail")).toBeVisible();
      await expect(page.locator(".top-stories-left-rail")).toHaveCount(0);

      // The logo, the first section link and the headline share one left edge.
      const edges = await page.evaluate(() => [".masthead-logo img", ".section-nav a", ".home-story-lead h2"].map((selector) =>
        Math.round(document.querySelector(selector)!.getBoundingClientRect().left)));
      expect(new Set(edges).size, edges.join(", ")).toBe(1);

      const positions = await page.locator("[data-homepage-top-stories] > .live-lead, [data-homepage-top-stories] > .top-stories-rail").evaluateAll((elements) =>
        elements.map((element) => ({
          className: element.className,
          top: element.getBoundingClientRect().top
        }))
      );
      expect(positions.map((entry) => entry.className)).toEqual([
        "live-lead",
        "top-stories-rail"
      ]);
      expect(positions[0].top).toBeLessThanOrEqual(positions[1].top);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

      await expectNoBrowserErrors(errors);
    });
  });

  test("article renders static content and hydrates its interactive islands", async ({ browser, page }) => {
    const errors = collectBrowserErrors(page);
    const response = await page.goto(ARTICLE_PATH, { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    await expect(page.locator("article h1")).toContainText("Weekly Wildcat fixture story");
    await expect(page.locator(".article-story")).toContainText("A deterministic story used to validate the static Weekly Wildcat build.");

    const articleSchema = await page.locator("#newsarticle-json-ld").textContent();
    expect(JSON.parse(articleSchema || "{}"), "NewsArticle JSON-LD should be valid JSON").toMatchObject({
      "@type": "NewsArticle"
    });
    await expect(page.locator(".article-share-actions button")).toHaveCount(2);
    await expect(page.locator(".article-newsletter-signup")).toBeVisible();
    await expect(page.locator(".reader-feedback")).toHaveCount(0);
    await expectNoBrowserErrors(errors);

    const noJs = await openWithoutJavaScript(browser, ARTICLE_PATH);
    try {
      await expect(noJs.page.locator("article h1")).toContainText("Weekly Wildcat fixture story");
      await expect(noJs.page.locator(".article-story")).toContainText("A deterministic story used to validate the static Weekly Wildcat build.");
      await expect(noJs.page.locator("#newsarticle-json-ld")).toHaveCount(1);
    } finally {
      await noJs.context.close();
    }
  });

  test("category pages render story links with JavaScript disabled", async ({ browser }) => {
    const noJs = await openWithoutJavaScript(browser, "/category/news/");
    try {
      expect(await noJs.page.title()).toContain("News");
      await expect(noJs.page.locator("main")).toContainText("News");
      expect(await noJs.page.locator('main a[href^="/2026/"]').count()).toBeGreaterThan(0);
    } finally {
      await noJs.context.close();
    }
  });

  test("the menu marks the current section and fits on one row", async ({ page }) => {
    const current = page.locator(".section-nav [aria-current]");
    await page.goto("/category/news/", { waitUntil: "domcontentloaded" });
    await expect(current).toHaveText("News");
    await expect(current).toHaveAttribute("aria-current", "page");
    await page.locator("main .story-package h2 a").first().click();
    await expect(page).toHaveURL(/\/\d{4}\/\d{2}\/\d{2}\/news\//);
    await expect(current).toHaveText("News");
    await expect(current).toHaveAttribute("aria-current", "true");
    await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("link", { name: "Arts & Culture" })).toHaveText("Arts");

    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(current).toHaveCount(0);
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const nav = await page.locator(".section-nav").evaluate((element) => element.scrollWidth - element.clientWidth);
      expect(nav, `menu overflow at ${width}px`).toBeLessThanOrEqual(0);
    }
  });

  test("search updates results and preserves browser history state", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    const response = await page.goto("/search/", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(200);
    const searchInput = page.locator("#search-query");
    await expect(searchInput).toBeVisible();
    await expect(page.locator(".search-result").first()).toBeVisible();

    await searchInput.fill("latest fixture");
    await expect.poll(() => page.locator(".search-result").count()).toBe(1);
    await expect(page.locator(".search-result h3")).toContainText("Weekly Wildcat latest fixture story");
    await expect.poll(() => new URL(page.url()).searchParams.get("q")).toBe("latest fixture");

    const news = page.getByRole("button", { name: /^News/ });
    await news.click();
    await expect.poll(() => new URL(page.url()).searchParams.get("section")).toBe("news");
    await expect(news).toHaveAttribute("aria-pressed", "true");
    await page.goBack();
    await expect.poll(() => new URL(page.url()).searchParams.get("section")).toBeNull();
    await expect(searchInput).toHaveValue("latest fixture");
    await page.goForward();
    await expect.poll(() => new URL(page.url()).searchParams.get("section")).toBe("news");

    await searchInput.press("Escape");
    await expect(searchInput).toHaveValue("");
    await expectNoBrowserErrors(errors);
  });

  test("search recovers when nothing is found or the index does not load", async ({ page }) => {
    await page.goto("/search/?q=zzqx&section=news", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Nothing found for “zzqx”." })).toBeVisible();
    await expect(page.locator(".search-result").first()).toBeVisible();
    await page.getByRole("button", { name: "Search everything" }).click();
    await expect.poll(() => new URL(page.url()).search).toBe("?q=zzqx");

    await page.route("**/_byline/search-index.json", (route) => route.abort());
    await page.goto("/search/?q=latest+fixture", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("alert")).toContainText("Search isn’t loading right now.");
    await page.unroute("**/_byline/search-index.json");
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.locator(".search-result")).toHaveCount(1);
  });

  test("sports records are normal static Pages, including with JavaScript disabled", async ({ page, browser }) => {
    const response = await page.goto("/sports-archive/", { waitUntil: "domcontentloaded" });
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Sports Archive", exact: true })).toBeVisible();
    await page.getByRole("link", { name: "View Football records" }).click();
    await expect(page.getByRole("heading", { name: "Football Archive", exact: true })).toBeVisible();
    await expect(page.locator(".static-page-content")).toContainText("Wildcats 0");
    await expect(page.locator(".static-page-content")).toContainText("Football JV");
    await expect(page.locator("table").filter({ hasText: "Head coach" })).toBeVisible();
    await page.goto("/sports/football-varsity/2025-26/", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/sports-archive-football-2\/#season-2025-26$/);
    await page.goto("/search/?q=Coach&type=archive", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".search-result")).toContainText("Football Archive");
    const noJs = await openWithoutJavaScript(browser, "/sports-archive-football-2/");
    try {
      await expect(noJs.page.locator(".static-page-content")).toContainText("Wildcats 0");
      await expect(noJs.page.getByRole("heading", { name: "Football Archive", exact: true })).toBeVisible();
    } finally {
      await noJs.context.close();
    }
  });

  test("renders the public 404 page", async ({ page }) => {
    const response = await page.goto("/this-route-does-not-exist/", { waitUntil: "domcontentloaded" });

    expect(response?.status()).toBe(404);
    await expect(page.locator("h1")).toHaveText("Page not found");
    await expect(page.locator(".not-found .story-teaser")).toHaveCount(3);

    await page.getByRole("searchbox").fill("latest fixture");
    await page.getByRole("searchbox").press("Enter");
    await expect(page).toHaveURL(/\/search\/\?q=latest\+fixture$/);
    await expect(page.locator(".search-result h3")).toContainText("latest fixture story");
  });
});
