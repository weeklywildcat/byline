"use client";

import { AdminRoot } from "@byline/newsroom-ui/components/admin-root";
import { SidebarProvider } from "@byline/newsroom-ui/ui/sidebar";
import { createAdminQueryClient } from "@byline/newsroom-screens/story/story-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { primaryNavigationFor } from "../../domain/navigation";
import { useNewsroomAccount, useNewsroomRoutes } from "./account";
import { BylineCreateProvider } from "./create";
import { routeSidebarWidthRule, shellRouteFor, ShellLayoutProvider, shellSidebarStyle, SidebarWidthSyncProvider, useAdaptiveNavigation, useCurrentShellLayout, useSidebarWidthLayout } from "./layout";
import { ShellNavigationProvider, useShellNavigation } from "./navigation";
import { NewsroomNavigateProvider } from "@byline/newsroom-ui/components/newsroom-link";
import { BylineSearchProvider } from "./search";
import { BylineShortcutsProvider } from "./shortcuts";
import { StoryStars } from "./StoryStars";
import { StorySwitcherProvider } from "./StorySwitcher";
import { CalendarWorkspaceShell } from "../calendar/CalendarWorkspaceShell";
import { StoriesWorkspaceShell } from "../stories/StoriesWorkspaceShell";
import { MediaWorkspaceShell } from "../media/MediaWorkspaceShell";
import { CollectionsWorkspaceShell } from "../collections/CollectionsWorkspaceShell";
import { SIDEBAR_COOKIE, SIDEBAR_SHORTCUT } from "./shell-config";
import { PresenceProvider } from "./PresenceProvider";
import { OnboardingProvider } from "../onboarding/OnboardingProvider";
import { SignOutPrompt } from "./sign-out";

/**
 * The Byline application shell's state, above every admin view: one query
 * cache for all Byline screens, the one shadcn Sidebar state (shared by the
 * Nav, the app header and any screen that needs it), guarded navigation, the
 * Create controller, the command palette, the Story switcher, the Stories,
 * Calendar, Media and Collections workspaces, first-run onboarding and the newsroom's one toaster (screens inside the shell render none of their own,
 * so a toast never appears twice).
 *
 * It adds no layout of its own: Payload's template still places the Nav and
 * the view, so Payload's document, form and lock infrastructure is untouched.
 * The Sidebar wrapper is `display: contents` for that reason; it exists only
 * so the shell's CSS variables and `group/sidebar-wrapper` reach both. Those
 * variables follow the layout's composition: a Story or Calendar workspace
 * reserves sidebar-09's 350px, everything else the ordinary 256px
 * (shell-config.ts), applied once
 * the sidebar for the new screen has mounted so the change animates.
 */
export function BylineShell({ defaultOpen, children }: { defaultOpen: boolean; children: ReactNode }) {
  const [client] = useState(createAdminQueryClient);
  const account = useNewsroomAccount();
  const routes = useNewsroomRoutes();
  const adaptive = useAdaptiveNavigation(routes.admin);
  const layout = useCurrentShellLayout(routes.admin, adaptive);
  const width = useSidebarWidthLayout(layout);
  const style = useMemo(() => shellSidebarStyle(width.applied, { fromRoute: width.fromRoute }), [width.applied, width.fromRoute]);
  const pathname = usePathname() ?? "";
  const search = useSearchParams()?.toString() ?? "";
  const widthRule = routeSidebarWidthRule(shellRouteFor(pathname, routes.admin, search));
  useSignedOutElsewhere(routes.admin);
  const warmHrefs = useMemo(() => account ? primaryNavigationFor(account.role).map((item) => `${routes.admin}${item.path}` || "/") : [], [account?.role, routes.admin]);
  return (
    <QueryClientProvider client={client}>
      {widthRule ? <style>{widthRule}</style> : null}
      <SidebarProvider defaultOpen={defaultOpen} keyboardShortcut={adaptive ? false : SIDEBAR_SHORTCUT} persistCookie={SIDEBAR_COOKIE} style={style}>
        <ShellLayoutProvider value={layout}>
          <SidebarWidthSyncProvider value={width.sync}>
            <ShellNavigationProvider warmHrefs={warmHrefs}>
              <SharedLinks>
              {/* Collections sits above Create and Search: ⌘K and every shared screen reach a Collection through it. */}
              <CollectionsWorkspaceShell>
                <BylineCreateProvider>
                  <BylineSearchProvider>
                    <BylineShortcutsProvider>
                      <StoryStars>
                        <StorySwitcherProvider>
                          <StoriesWorkspaceShell>
                            <CalendarWorkspaceShell>
                              <MediaWorkspaceShell><PresenceProvider><OnboardingProvider>{children}</OnboardingProvider></PresenceProvider></MediaWorkspaceShell>
                            </CalendarWorkspaceShell>
                          </StoriesWorkspaceShell>
                        </StorySwitcherProvider>
                      </StoryStars>
                    </BylineShortcutsProvider>
                  </BylineSearchProvider>
                </BylineCreateProvider>
              </CollectionsWorkspaceShell>
              </SharedLinks>
            </ShellNavigationProvider>
          </SidebarWidthSyncProvider>
        </ShellLayoutProvider>
        {account ? <AdminRoot className="byline-shell-toaster"><SignOutPrompt /></AdminRoot> : null}
      </SidebarProvider>
    </QueryClientProvider>
  );
}

/**
 * When this device's sign-in ends in another tab (a Wildcat Polls kiosk takes
 * over the iPad), every other Byline tab leaves for the login screen at once
 * instead of keeping newsroom pages on screen.
 */
function useSignedOutElsewhere(admin: string) {
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("byline-account");
    channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
      if (event.data?.type === "signed-out" && !(window as { bylineHandingOff?: boolean }).bylineHandingOff) window.location.replace(`${admin}/login`);
    };
    return () => channel.close();
  }, [admin]);
}

/** Shared screens' links (activity, avatars, staff profiles) leave through the shell, with its unsaved-work guard. */
function SharedLinks({ children }: { children: ReactNode }) {
  const { navigate } = useShellNavigation();
  return <NewsroomNavigateProvider value={navigate}>{children}</NewsroomNavigateProvider>;
}
