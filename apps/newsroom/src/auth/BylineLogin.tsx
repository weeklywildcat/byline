/// <reference types="next/image-types/global" />

import { after } from "next/server";
import { redirect } from "next/navigation";
import type { AdminViewServerProps } from "payload";
import logo from "../../../web/public/brand/weekly-wildcat-wide-logo.svg";
import { requestUser } from "../access/user";
import { ChromebookLoginGate } from "../ui/ChromebookPrivacy";
import { isChromebook } from "./chromebook";
import "../ui/login.css";
import { GOOGLE_BUTTON, GOOGLE_CREDENTIAL, GOOGLE_START, googleConfig, newsroomReturnTo } from "./config";
import { LoginForm } from "./LoginForm";
import { LoginPhoto } from "./LoginPhoto";
import { DBSC, PASSKEY, dbscConfig, passkeyConfig } from "./modern-config";
import { loginPhoto, nextLoginPhoto, preferredPhoto } from "./unsplash";

// The two-column layout in login.css starts here; keep the two in step.
const PHOTO_MEDIA = "(min-width: 900px) and (orientation: landscape)";

export function BylineLogin({ initPageResult: { req }, searchParams }: AdminViewServerProps) {
  const { payload } = req;
  const { admin, routes } = payload.config;
  const returnTo = newsroomReturnTo(searchParams?.redirect, routes.admin);
  if (requestUser(req)) redirect(returnTo);

  const google = googleConfig(routes.api);
  const failed = searchParams?.google === "failed";
  const photo = loginPhoto(after, preferredPhoto(req.headers.get("cookie")));
  // Fetched once this one has loaded, so the next visit's photograph is already in the browser's cache.
  const next = photo && nextLoginPhoto(photo);
  const chromebook = isChromebook(req.headers);
  const form = (
    <LoginForm
      key={failed ? "google-failed" : "login"}
      google={google && {
        clientId: google.clientId,
        href: `${routes.api}${GOOGLE_START}?${new URLSearchParams({ returnTo })}`,
        domain: google.hostedDomain,
        challengeUrl: `${routes.api}${GOOGLE_BUTTON}?${new URLSearchParams({ returnTo })}`,
        credentialUrl: `${routes.api}${GOOGLE_CREDENTIAL}`,
      }}
      googleFailed={failed}
      showPasswordByDefault={chromebook}
      passkeyBase={!chromebook && passkeyConfig() ? routes.api + PASSKEY : null}
      dbscBase={dbscConfig() ? routes.api + DBSC : null}
      endpoint={`${routes.api}/${admin.user}/login`}
      meUrl={`${routes.api}/${admin.user}/me`}
      returnTo={returnTo}
      forgotHref={payload.email.name === "console" ? null : `${routes.admin}${admin.routes.forgot}`}
    />
  );
  return (
    <main className="byline-ui-root">
      <div className="byline-login">
        <section className="byline-login-main" aria-labelledby="byline-login-title">
          <div className="byline-login-content">
            <img className="byline-login-logo" src={logo.src} alt="Weekly Wildcat" />
            <h1 id="byline-login-title" className="byline-login-sr">Sign in to Byline</h1>
            {chromebook ? <ChromebookLoginGate>{form}</ChromebookLoginGate> : form}
          </div>
        </section>
        {/* The photograph is decoration: the page is complete without it. Where the panel is hidden the
            browser never requests it, because the picture's only source is gated on the same media query. */}
        <aside className="byline-login-art">
          {photo && <LoginPhoto srcSet={photo.srcSet} sizes={photo.sizes} media={PHOTO_MEDIA}
            next={next ? { id: next.id, srcSet: next.srcSet, sizes: next.sizes } : undefined} />}
          {photo && <p className="byline-login-credit">
            Photo by <a href={photo.photographer} target="_blank" rel="noopener noreferrer">{photo.name}</a>
            {" on "}<a href={photo.photo} target="_blank" rel="noopener noreferrer">Unsplash</a>
          </p>}
        </aside>
      </div>
    </main>
  );
}
