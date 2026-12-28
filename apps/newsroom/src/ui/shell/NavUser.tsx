"use client";

import { useNewsroomAccount, useNewsroomRoutes } from "./account";
import { Avatar, AvatarFallback, AvatarImage } from "@byline/newsroom-ui/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "@byline/newsroom-ui/ui/dropdown-menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@byline/newsroom-ui/ui/sidebar";
import { cn } from "@byline/newsroom-ui/lib/utils";
import { ChevronsUpDown, Compass, Keyboard, LogOut, NotebookPen, Settings, UserRound, Wrench } from "lucide-react";
import { ShellLink } from "./navigation";
import { initials } from "../person-name";
import { useSignOut } from "./sign-out";
import { useBylineShortcuts } from "./shortcuts";
import { useOnboarding } from "../onboarding/OnboardingProvider";
import { tourAnchor } from "../onboarding/tour-targets";

export type ShellUser = { name: string; subtitle: string; avatarUrl: string | null; profileHref?: string | null };

export { initials };

function Identity({ user, compact = false }: { user: ShellUser; compact?: boolean }) {
  const avatar = (
    <Avatar className="size-8 rounded-lg after:rounded-lg">
      {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt="" className="rounded-lg" /> : null}
      <AvatarFallback className="rounded-lg" aria-hidden="true">{initials(user.name)}</AvatarFallback>
    </Avatar>
  );
  if (compact) return avatar;
  return (
    <>
      {avatar}
      <span className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{user.name}</span>
        <span className="truncate text-xs text-muted-foreground">{user.subtitle}</span>
      </span>
    </>
  );
}

/**
 * The account menu in the sidebar footer, kept short: My profile (which holds
 * sign-in security and connected apps as tabs), the personal tools, one
 * administration entry and one Sign out. Administrators get System
 * administration, which opens on Site; editors, who manage only People, get
 * Site. Neither ever reads as part of the newsroom's navigation. Links use the
 * same guarded navigation as the sidebar. `compact` (the Story workspace's icon
 * rail) shows only the avatar, with the name as its tooltip, whatever state
 * the sidebar around it is in; the menu is the same.
 */
export function NavUser({ user, systemHref, logoutUrl, loginHref, compact = false }: { user: ShellUser; systemHref: string | null; logoutUrl: string; loginHref: string; compact?: boolean }) {
  const account = useNewsroomAccount();
  const canManagePeople = account?.role === "editor" || account?.role === "administrator";
  const { admin } = useNewsroomRoutes();
  const { isMobile, state } = useSidebar();
  const { signingOut, signOut } = useSignOut(logoutUrl, loginHref);
  const { openHelp } = useBylineShortcuts();
  const { replayWelcome } = useOnboarding();

  return (
    <SidebarMenu {...tourAnchor("account")}>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger render={<SidebarMenuButton type="button" size="lg" tooltip={compact ? { children: user.name, hidden: false } : state === "collapsed" ? user.name : undefined} aria-label={`Account: ${user.name}`} className={cn("data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground", compact && "md:h-8 md:p-0 any-pointer-coarse:justify-center")} />}>
            <Identity user={user} compact={compact} />
            {compact ? null : <ChevronsUpDown className="ml-auto size-4" aria-hidden="true" />}
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" side={isMobile ? "top" : "right"} align="end" sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel className="p-0 font-normal">
                <span className="flex items-center gap-2 px-1 py-1.5 text-left text-sm"><Identity user={user} /></span>
              </DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {/* My profile holds Security and Connected apps as tabs; an account with no staff profile opens on Security. */}
            <DropdownMenuItem render={<ShellLink href={user.profileHref ?? `${admin}/security`} />}><UserRound aria-hidden="true" />My profile</DropdownMenuItem>
            {/* Field Mode: the reporter's phone-first capture screen (its own shell, docs/field-mode.md). */}
            <DropdownMenuItem render={<ShellLink href={`${admin}/field`} />}><NotebookPen aria-hidden="true" />Field Mode</DropdownMenuItem>
            <DropdownMenuItem onClick={openHelp}><Keyboard aria-hidden="true" />Keyboard shortcuts<DropdownMenuShortcut>?</DropdownMenuShortcut></DropdownMenuItem>
            <DropdownMenuItem onClick={replayWelcome}><Compass aria-hidden="true" />Take the Byline tour</DropdownMenuItem>
            <DropdownMenuSeparator />
            {systemHref ? (
              <DropdownMenuItem render={<ShellLink href={`${admin}/site`} />}><Wrench aria-hidden="true" />System administration</DropdownMenuItem>
            ) : canManagePeople ? (
              <DropdownMenuItem render={<ShellLink href={`${admin}/site`} />}><Settings aria-hidden="true" />Site</DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={signOut} disabled={signingOut}><LogOut aria-hidden="true" />{signingOut ? "Signing out…" : "Sign out"}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
