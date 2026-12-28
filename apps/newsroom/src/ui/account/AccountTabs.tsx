"use client";

import type { ReactNode } from "react";
import { Button } from "@byline/newsroom-ui/ui/button";
import { ButtonGroup } from "@byline/newsroom-ui/ui/button-group";
import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { useNewsroomRoutes } from "../shell/account";
import { ShellLink } from "../shell/navigation";

export type SectionLink = { key: string; label: string; path: string };

/** Sibling screens under one heading. Links, not tabs: each is its own place with its own URL. */
export function SectionTabs({ label, links, current }: { label: string; links: readonly SectionLink[]; current: string }) {
  const { admin } = useNewsroomRoutes();
  return (
    <ButtonGroup aria-label={label} className="flex-wrap">
      {links.map((link) => (
        <Button key={link.key} type="button" size="sm" variant={link.key === current ? "secondary" : "outline"} nativeButton={false} role="link" className="pointer-coarse:min-h-11" render={<ShellLink href={`${admin}${link.path}`} aria-current={link.key === current ? "page" : undefined} />}>
          {link.label}
        </Button>
      ))}
    </ButtonGroup>
  );
}

export type AccountTab = "profile" | "security" | "connected-apps" | "appearance";

/**
 * My profile's tabs: the public profile, sign-in security, connected apps and
 * appearance. An account without a linked staff profile has no Profile tab.
 */
export function AccountTabs({ current, hasProfile }: { current: AccountTab; hasProfile: boolean }) {
  const links: SectionLink[] = [
    ...(hasProfile ? [{ key: "profile", label: "Profile", path: "/profile" }] : []),
    { key: "security", label: "Security", path: "/security" },
    { key: "connected-apps", label: "Connected apps", path: "/connected-apps" },
    { key: "appearance", label: "Appearance", path: "/appearance" }
  ];
  return <SectionTabs label="My profile" links={links} current={current} />;
}

/**
 * The frame the other account tabs share with My profile: the same
 * width and the same sticky bar with the account's tabs, so moving between
 * them does not shift the page.
 */
export function AccountPage({ current, hasProfile, children }: { current: AccountTab; hasProfile: boolean; children: ReactNode }) {
  return (
    <AdminRoot toaster={false}>
      <main className="mx-auto flex w-full min-w-0 max-w-[1240px] flex-col gap-5 px-4 py-6 lg:px-6">
        <div className="sticky top-12 z-20 -mx-4 -mt-6 flex min-h-14 items-center border-b bg-background px-4 py-2.5 lg:-mx-6 lg:px-6">
          <AccountTabs current={current} hasProfile={hasProfile} />
        </div>
        <div className="grid w-full max-w-3xl min-w-0 gap-4">{children}</div>
      </main>
    </AdminRoot>
  );
}

export type AdministrationTab = "site" | "records";

const ADMINISTRATION_LINKS: readonly SectionLink[] = [
  { key: "site", label: "Site", path: "/site" },
  { key: "records", label: "Raw records", path: "/system" }
];

/** System administration's two halves: Site settings and Payload's raw records. Administrators only. */
export function AdministrationTabs({ current }: { current: AdministrationTab }) {
  return <SectionTabs label="System administration" links={ADMINISTRATION_LINKS} current={current} />;
}
