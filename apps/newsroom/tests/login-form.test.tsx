// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LoginForm } from "../src/auth/LoginForm";

const google = {
  clientId: "fixture.apps.googleusercontent.com", domain: "weeklywildcat.com",
  href: "/google", challengeUrl: "/challenge", credentialUrl: "/credential",
};

function login(showPasswordByDefault: boolean, googleFailed = false) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<LoginForm google={google} googleFailed={googleFailed}
    showPasswordByDefault={showPasswordByDefault} endpoint="/api/users/login" returnTo="/admin" forgotHref={null} />);
  return host;
}

describe("default sign-in form", () => {
  it("opens the email/password form on Chromebooks and retains Google", () => {
    const host = login(true);
    expect(host.querySelector("form")?.hidden).toBe(false);
    expect(host.querySelector('input[name="email"]')).not.toBeNull();
    expect(host.querySelector('input[name="password"]')).not.toBeNull();
    expect(host.querySelector('a[href="/google"]')).not.toBeNull();
    expect(host.querySelector('[aria-controls="byline-password-form"]')?.getAttribute("aria-expanded")).toBe("true");
  });

  it("keeps Google-first sign-in unchanged elsewhere and opens passwords on Google failure", () => {
    expect(login(false).querySelector("form")?.hidden).toBe(true);
    expect(login(false, true).querySelector("form")?.hidden).toBe(false);
  });
});
