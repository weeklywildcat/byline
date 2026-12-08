import { afterEach, describe, expect, it, vi } from "vitest";
import { googleConfig, newsroomReturnTo } from "../src/auth/config";
import { beginGoogleRoundTrip, readGoogleRoundTrip } from "../src/auth/google-round-trip";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("login boundary", () => {
  it("rejects incomplete or insecure Google configuration", () => {
    const env = {
      NODE_ENV: "test" as const,
      BYLINE_GOOGLE_CLIENT_ID: "test.apps.googleusercontent.com",
      BYLINE_GOOGLE_CLIENT_SECRET: "fixture",
      BYLINE_GOOGLE_HOSTED_DOMAIN: "weeklywildcat.com",
      BYLINE_NEWSROOM_URL: "http://localhost:3010",
    };
    expect(googleConfig("/api", env)?.callback).toBe("http://localhost:3010/api/byline/auth/google/callback");
    expect(googleConfig("/api", { ...env, BYLINE_GOOGLE_CLIENT_SECRET: "" })).toBeNull();
    expect(googleConfig("/api", { ...env, NODE_ENV: "production" })).toBeNull();
    expect(googleConfig("/api", { ...env, BYLINE_NEWSROOM_URL: "https://example.test/wrong-path" })).toBeNull();
  });

  it("accepts only normalized newsroom redirects", () => {
    expect(newsroomReturnTo("/admin/stories?view=mine", "/admin")).toBe("/admin/stories?view=mine");
    for (const value of ["//example.test", "/\\example.test", "https://example.test", "/%2fexample.test",
      "/admin/../preview", "/administer", "/admin/%252f..", "/admin/%2e%2e/elsewhere", ["/admin/stories"]]) {
      expect(newsroomReturnTo(value, "/admin")).toBe("/admin");
    }
  });

  it("requires the initiating cookie, matching state and an unexpired signed round trip", () => {
    vi.useFakeTimers();
    const trip = beginGoogleRoundTrip("/admin/stories", "fixture");
    expect(readGoogleRoundTrip(trip.value, trip.state, "fixture")).toMatchObject({
      nonce: trip.nonce, returnTo: "/admin/stories",
    });
    expect(readGoogleRoundTrip(undefined, trip.state, "fixture")).toBeNull();
    expect(readGoogleRoundTrip(trip.value, "a".repeat(43), "fixture")).toBeNull();
    expect(readGoogleRoundTrip(trip.value, trip.state, "other-secret")).toBeNull();
    vi.advanceTimersByTime(10 * 60_000);
    expect(readGoogleRoundTrip(trip.value, trip.state, "fixture")).toBeNull();
  });
});

it("loads photos off the request path, coalesces refreshes and excludes untrusted records", async () => {
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "server-fixture-photo-key");
  vi.resetModules();
  const { loginPhoto } = await import("../src/auth/unsplash");
  const photo = {
    width: 6000, height: 4000, urls: { raw: "https://images.unsplash.com/photo-fixture?ixid=test-photo", regular: "https://images.unsplash.com/photo-fixture?w=1080&q=80" },
    user: { name: "Photographer", links: { html: "https://unsplash.com/@photo" } },
    links: { html: "https://unsplash.com/photos/example" },
  };
  const fetch = vi.fn().mockResolvedValue(Response.json([
    { ...photo, width: 1200 }, { ...photo, width: 2000, height: 1200 },
    { ...photo, urls: { raw: "https://bad.test/photo" } },
    { ...photo, user: { ...photo.user, name: "server-fixture-photo-key" } }, photo,
  ]));
  vi.stubGlobal("fetch", fetch);
  const schedule = vi.fn<(task: () => Promise<void>) => void>();
  const cold = loginPhoto(schedule);
  expect(cold).toMatchObject({ name: "Yoshi Takekawa", photo: "https://unsplash.com/photos/4qKVQYOluDk?utm_source=weekly_wildcat_cms&utm_medium=referral" });
  expect(loginPhoto(schedule)).toEqual(cold);
  // Never more than 2560 pixels wide, even from a 4032-pixel original.
  expect(cold?.srcSet).toContain("2560w");
  expect(cold?.srcSet).not.toContain("4032w");
  expect(fetch).not.toHaveBeenCalled();
  expect(schedule).toHaveBeenCalledTimes(1);
  await schedule.mock.calls[0][0]();
  const result = loginPhoto(schedule)!;
  expect(result).toMatchObject({
    sizes: "max(50vw, 150.00vh)", name: "Photographer",
    photographer: "https://unsplash.com/@photo?utm_source=weekly_wildcat_cms&utm_medium=referral",
    photo: "https://unsplash.com/photos/example?utm_source=weekly_wildcat_cms&utm_medium=referral",
  });
  const candidates = result.srcSet.split(", ").map(candidate => {
    const [url, descriptor] = candidate.split(" ");
    const image = new URL(url!);
    expect(image.origin).toBe("https://images.unsplash.com");
    expect(image.searchParams.get("ixid")).toBe("test-photo");
    expect(image.searchParams.get("auto")).toBe("format");
    expect(image.searchParams.get("q")).toBe("75");
    expect(image.searchParams.get("w") + "w").toBe(descriptor);
    return Number(image.searchParams.get("w"));
  });
  expect(candidates).toEqual([1280, 1600, 1920, 2560]);
  expect(schedule).toHaveBeenCalledTimes(1);
});

it("retains known-good photos when a refresh fails or returns no usable records", async () => {
  vi.useFakeTimers();
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "server-fixture-photo-key");
  vi.resetModules();
  const { loginPhoto } = await import("../src/auth/unsplash");
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([{
      width: 3200, height: 1800, urls: { regular: "https://images.unsplash.com/photo-fixture?ixid=test-photo&fm=jpg&w=1080&q=80" },
      user: { username: "photo", name: "Photographer", links: { html: "https://unsplash.com/photo" } },
      links: { html: "https://unsplash.com/photos/example" },
    }]))
    .mockResolvedValueOnce(Response.json({}, { status: 429 }))
    .mockResolvedValueOnce(Response.json([]))
    .mockRejectedValueOnce(new Error("private request must not appear in logs"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", fetch);
  const schedule = vi.fn<(task: () => Promise<void>) => void>();
  expect(loginPhoto(schedule)?.name).toBe("Yoshi Takekawa");
  await schedule.mock.calls[0][0]();
  const cached = loginPhoto(schedule);
  expect(cached).toMatchObject({ name: "Photographer", photographer: "https://unsplash.com/@photo?utm_source=weekly_wildcat_cms&utm_medium=referral" });
  expect(cached?.srcSet).toContain("2560w");
  expect(cached?.srcSet).not.toContain("3200w");
  expect(cached?.srcSet).toContain("ixid=test-photo");
  expect(cached?.srcSet).not.toContain("fm=jpg");
  vi.advanceTimersByTime(12 * 60 * 60_000);
  expect(loginPhoto(schedule)).toEqual(cached);
  await schedule.mock.calls[1][0]();
  expect(loginPhoto(schedule)).toEqual(cached);
  vi.advanceTimersByTime(15 * 60_000);
  expect(loginPhoto(schedule)).toEqual(cached);
  await schedule.mock.calls[2][0]();
  expect(loginPhoto(schedule)).toEqual(cached);
  vi.advanceTimersByTime(15 * 60_000);
  loginPhoto(schedule);
  await schedule.mock.calls[3][0]();
  expect(loginPhoto(schedule)).toEqual(cached);
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(warn).toHaveBeenCalledTimes(3);
  expect(JSON.stringify(warn.mock.calls)).not.toContain("private request");
});

it("shows the credited fallback when the API fails or is not configured, unless photos are disabled", async () => {
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "server-fixture-photo-key");
  vi.resetModules();
  const { loginPhoto } = await import("../src/auth/unsplash");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({}, { status: 503 })));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const schedule = vi.fn<(task: () => Promise<void>) => void>();
  const cold = loginPhoto(schedule);
  expect(cold?.name).toBe("Yoshi Takekawa");
  await schedule.mock.calls[0][0]();
  expect(loginPhoto(schedule)).toEqual(cold);
  expect(schedule).toHaveBeenCalledTimes(1);
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "");
  expect(loginPhoto(schedule)).toEqual(cold);
  expect(schedule).toHaveBeenCalledTimes(1);
  vi.stubEnv("BYLINE_LOGIN_PHOTOS", "off");
  expect(loginPhoto(schedule)).toBeUndefined();
});

it("never requests more pixels than the photo has", async () => {
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "server-fixture-photo-key");
  vi.resetModules();
  const { loginPhoto } = await import("../src/auth/unsplash");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([{
    width: 2400, height: 1600, urls: { raw: "https://images.unsplash.com/photo-fixture?ixid=test-photo" },
    user: { name: "Photographer", links: { html: "https://unsplash.com/@photo" } },
    links: { html: "https://unsplash.com/photos/example" },
  }])));
  const schedule = vi.fn<(task: () => Promise<void>) => void>();
  loginPhoto(schedule);
  await schedule.mock.calls[0][0]();
  expect(loginPhoto(schedule)!.srcSet.split(", ").map(candidate => Number(candidate.split(" ")[1]!.slice(0, -1))))
    .toEqual([1280, 1600, 1920, 2400]);
});

describe("expired session", () => {
  it("sends an anonymous visitor to login carrying the address they wanted", async () => {
    const { loginRedirectUrl } = await import("../src/auth/session");
    const base = { admin: "/admin", login: "/login" };
    expect(loginRedirectUrl(base)).toBe("/admin/login?redirect=%2Fadmin");
    expect(loginRedirectUrl({ ...base, segments: ["stories"], searchParams: { view: "mine", redirect: "/x" } }))
      .toBe("/admin/login?redirect=%2Fadmin%2Fstories%3Fview%3Dmine");
    // What the login view will accept back is exactly this address.
    expect(newsroomReturnTo("/admin/stories?view=mine", "/admin")).toBe("/admin/stories?view=mine");
  });

  it("returns to the Collections workspace and preserves the open collection after login", async () => {
    const { loginRedirectUrl } = await import("../src/auth/session");
    const login = new URL(loginRedirectUrl({
      admin: "/admin",
      login: "/login",
      segments: ["byline-collections"],
      searchParams: { collection: "12", tab: "reporting", interview: "34" },
    }), "https://newsroom.example");
    const returnTo = login.searchParams.get("redirect");
    expect(newsroomReturnTo(returnTo, "/admin")).toBe("/admin/collections?collection=12&tab=reporting&interview=34");
  });

  it("redirects only when there is no user, so a disabled account still sees why", async () => {
    const { redirectIfSignedOut } = await import("../src/auth/session");
    const payload = { config: { routes: { admin: "/admin" }, admin: { routes: { login: "/login" } } } } as never;
    let thrown: { digest?: string } | undefined;
    try { redirectIfSignedOut({ req: { user: null, payload } as never, params: { segments: ["calendar"] } }); }
    catch (error) { thrown = error as { digest?: string }; }
    expect(thrown?.digest).toContain("NEXT_REDIRECT;replace;/admin/login?redirect=%2Fadmin%2Fcalendar");
    expect(() => redirectIfSignedOut({ req: { user: { id: 1, enabled: false }, payload } as never })).not.toThrow();
  });
});

it("shows the photo a browser fetched ahead, and picks a different one to fetch next", async () => {
  vi.stubEnv("BYLINE_UNSPLASH_ACCESS_KEY", "server-fixture-photo-key");
  vi.resetModules();
  const { loginPhoto, nextLoginPhoto, preferredPhoto } = await import("../src/auth/unsplash");
  const photo = (id: string) => ({
    width: 6000, height: 4000, urls: { raw: `https://images.unsplash.com/photo-${id}?ixid=test` },
    user: { name: `Photographer ${id}`, links: { html: "https://unsplash.com/@photo" } },
    links: { html: `https://unsplash.com/photos/${id}` },
  });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json([photo("alpha"), photo("beta"), photo("gamma")])));
  const schedule = vi.fn<(task: () => Promise<void>) => void>();
  // Before the pool exists there is only the fallback, and nothing to fetch ahead.
  const cold = loginPhoto(schedule, "beta")!;
  expect(cold.id).toBe("4qKVQYOluDk");
  expect(nextLoginPhoto(cold)).toBeUndefined();
  await schedule.mock.calls[0]![0]();

  expect(loginPhoto(schedule, "beta")?.id).toBe("beta");
  // An unknown or malformed hint falls back to a random pool photo.
  expect(["alpha", "beta", "gamma"]).toContain(loginPhoto(schedule, "removed")?.id);
  expect(["alpha", "beta", "gamma"]).toContain(loginPhoto(schedule, "../beta")?.id);
  for (let attempt = 0; attempt < 10; attempt++) {
    const current = loginPhoto(schedule)!;
    const next = nextLoginPhoto(current)!;
    expect(next.id).not.toBe(current.id);
    expect(["alpha", "beta", "gamma"]).toContain(next.id);
  }

  expect(preferredPhoto("theme=dark; byline-login-photo=beta; other=1")).toBe("beta");
  expect(preferredPhoto("byline-login-photo=a%20b")).toBeNull();
  expect(preferredPhoto("")).toBeNull();
  expect(preferredPhoto(null)).toBeNull();
});
