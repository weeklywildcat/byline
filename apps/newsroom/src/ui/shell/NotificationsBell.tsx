"use client";

import { Badge } from "@byline/newsroom-ui/ui/badge";
import { Button } from "@byline/newsroom-ui/ui/button";
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle, DrawerTrigger } from "@byline/newsroom-ui/ui/drawer";
import { Popover, PopoverContent, PopoverDescription, PopoverTitle, PopoverTrigger } from "@byline/newsroom-ui/ui/popover";
import { useIsMobile } from "@byline/newsroom-ui/lib/hooks";
import { Bell, Settings2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { atLeast } from "../../access/user";
import type { InboxItem, InboxResponse } from "../../newsroom/notifications";
import { useNewsroomAccount, useNewsroomRoutes } from "./account";
import { useShellNavigation } from "./navigation";
import { NotificationList } from "./NotificationList";
import { NotificationSettings } from "./NotificationSettings";
import { usePush } from "./use-push";

const POLL_MS = 60_000;
const PAGE = 20;
/** Remembers that this browser was offered push and said not now. */
const OFFER_KEY = "byline:push:offer-dismissed";
/** A browser that blocks storage throws on read and write; the offer then just comes back next time. */
function offerWasDismissed() {
  try { return window.localStorage.getItem(OFFER_KEY) === "1"; } catch { return false; }
}
function rememberOfferDismissed() {
  try { window.localStorage.setItem(OFFER_KEY, "1"); } catch { /* nothing to keep it in */ }
}

/**
 * The header's notifications: an unread count, what is still waiting on the
 * person, recent updates, and what they choose to receive. A popover on a
 * computer and a drawer on a phone. Polls once a minute while the tab is
 * visible, and at once when a push arrives; it never blocks the shell.
 */
export function NotificationsBell() {
  const account = useNewsroomAccount();
  const { api } = useNewsroomRoutes();
  const { navigate } = useShellNavigation();
  const phone = useIsMobile();
  const accountId = account?.id ?? null;
  const push = usePush(api, accountId);
  const [inbox, setInbox] = useState<InboxResponse | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [open, setOpen] = useState(false);
  const [settings, setSettings] = useState(false);
  const [failed, setFailed] = useState(false);
  const [offerDismissed, setOfferDismissed] = useState(true);
  /** The newest waiting notification already seen, so only a new one is announced. */
  const seen = useRef<number | null>(null);
  const openRef = useRef(open);
  openRef.current = open;

  const showBadge = useCallback((count: number) => {
    const badge = navigator as Navigator & { setAppBadge?: (count: number) => Promise<void> };
    void badge.setAppBadge?.(count).catch(() => undefined);
  }, []);

  const markRead = useCallback(async (ids: number[]) => {
    if (!ids.length) return;
    const read = (item: InboxItem) => (item.ids.some((id) => ids.includes(id)) ? { ...item, readAt: item.readAt ?? new Date().toISOString() } : item);
    setInbox((current) => current && ({ ...current, items: current.items.map(read), waiting: current.waiting.map(read) }));
    try {
      const response = await fetch(`${api}/byline/notifications/read`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
      if (!response.ok) return;
      const { unread: left } = (await response.json()) as { unread: number };
      setInbox((current) => current && ({ ...current, unread: left }));
      showBadge(left);
    } catch { /* the next poll shows what is true */ }
  }, [api, showBadge]);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`${api}/byline/notifications?limit=${limit}`, { credentials: "same-origin", cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const next = (await response.json()) as InboxResponse;
      setInbox(next);
      setFailed(false);
      showBadge(next.unread);
      const newest = next.waiting.reduce((max, item) => Math.max(max, item.id), 0);
      const fresh = seen.current === null ? undefined : next.waiting.find((item) => item.id > seen.current! && !item.readAt);
      seen.current = Math.max(seen.current ?? 0, newest);
      // Something new that needs them, while they are looking at Byline: say so where they are.
      if (fresh && !openRef.current && document.visibilityState === "visible") {
        const { href } = fresh;
        toast(fresh.text, { id: `notification-${fresh.id}`, ...(href ? { action: { label: fresh.action, onClick: () => { void markRead(fresh.ids); navigate(href); } } } : {}) });
      }
    } catch {
      setFailed(true);
    }
  }, [api, limit, markRead, navigate, showBadge]);

  useEffect(() => {
    if (accountId === null) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [accountId, load]);

  // The push worker asks an open window to refresh, or to open what was tapped.
  useEffect(() => {
    if (accountId === null || !("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent<{ type?: string; url?: string }>) => {
      if (event.data?.type === "byline:notification") void load();
      const url = event.data?.url;
      if (event.data?.type === "byline:open" && typeof url === "string" && url.startsWith("/") && !url.startsWith("//")) {
        event.ports[0]?.postMessage("ok");
        setOpen(false);
        navigate(url);
        void load();
      }
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.startMessages?.();
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [accountId, load, navigate]);

  // Emails link to `?notifications=settings`: open the settings once, then drop the parameter.
  useEffect(() => {
    if (accountId === null) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get("notifications") !== "settings") return;
    url.searchParams.delete("notifications");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    setSettings(true);
    setOpen(true);
  }, [accountId]);

  useEffect(() => {
    setOfferDismissed(offerWasDismissed());
  }, []);

  if (!account) return null;
  const unread = inbox?.unread ?? 0;
  const waiting = inbox?.waiting ?? [];
  const waitingIds = new Set(waiting.map((item) => item.id));
  const updates = (inbox?.items ?? []).filter((item) => !waitingIds.has(item.id));
  const unreadIds = [...waiting, ...updates].filter((item) => !item.readAt).flatMap((item) => item.ids);
  const offer = !offerDismissed && push.status?.configured && !push.endpoint && !push.blocked && push.support !== "unsupported";

  const change = (next: boolean) => {
    setOpen(next);
    if (next) void load();
    else setSettings(false);
  };
  const openItem = (item: InboxItem) => { if (!item.readAt) void markRead(item.ids); setOpen(false); };
  const acknowledge = async (item: InboxItem) => {
    const response = await fetch(`${api}/byline/assignments/actions`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "acknowledge", ids: [item.acknowledge] }) }).catch(() => null);
    const result = response?.ok ? ((await response.json()) as { results?: Array<{ ok: boolean; error?: string }> }).results?.[0] : undefined;
    if (!result?.ok) { toast.error(result?.error ?? "Byline couldn't save that. Try again."); return; }
    toast.success("Marked as received.");
    await markRead(item.ids);
    void load();
  };
  const dismissOffer = () => { rememberOfferDismissed(); setOfferDismissed(true); };

  const trigger = <Button type="button" variant="ghost" size="icon" className="byline-header-notifications relative" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} />;
  const face = (
    <>
      <Bell aria-hidden="true" />
      {unread > 0 ? <Badge className="pointer-events-none absolute -top-1 -right-1 h-4 min-w-4 justify-center rounded-full px-1 text-[10px] tabular-nums">{unread > 99 ? "99+" : unread}</Badge> : null}
    </>
  );
  const title = settings ? "Notification settings" : "Notifications";
  const description = settings ? "Choose what Byline tells you about." : "What is waiting on you and recent updates.";
  const actions = (
    <div className="ml-auto flex shrink-0 items-center gap-1">
      {!settings && unreadIds.length ? <Button type="button" variant="ghost" size="sm" onClick={() => void markRead(unreadIds.slice(0, 200)).then(load)}>Mark all read</Button> : null}
      <Button type="button" variant={settings ? "secondary" : "ghost"} size="icon-sm" aria-label={settings ? "Back to notifications" : "Notification settings"} aria-pressed={settings} onClick={() => setSettings((current) => !current)}>
        <Settings2 aria-hidden="true" />
      </Button>
    </div>
  );
  const body = settings ? (
    <NotificationSettings push={push} emailConfigured={inbox?.emailConfigured ?? true} editor={atLeast(account, "editor")} />
  ) : (
    <>
      {offer ? (
        <div className="flex items-start gap-2 border-b bg-muted/50 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">Get these on this device</p>
            <p className="text-xs text-muted-foreground">{push.support === "install-first" ? "First add Byline to your Home Screen (Share, then Add to Home Screen) and open it from there." : "Know when something needs you, even with Byline closed."}</p>
            {push.support === "ready" ? <Button type="button" size="sm" className="mt-2" disabled={push.busy} onClick={() => void push.enable()}>Turn on notifications</Button> : null}
          </div>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Not now" onClick={dismissOffer}><X aria-hidden="true" /></Button>
        </div>
      ) : null}
      {failed && !inbox ? <p className="px-4 py-8 text-center text-sm text-muted-foreground">Notifications couldn't load. They'll retry shortly.</p> : null}
      {inbox ? (
        <NotificationList waiting={waiting} updates={updates} hasMore={inbox.hasMore && limit < 100} onOpen={openItem} onRead={(item) => void markRead(item.ids)} onAcknowledge={(item) => void acknowledge(item)} onMore={() => setLimit((current) => Math.min(current + PAGE, 100))} />
      ) : null}
    </>
  );

  if (phone) {
    return (
      <Drawer open={open} onOpenChange={change}>
        <DrawerTrigger render={trigger}>{face}</DrawerTrigger>
        <DrawerContent className="h-[85dvh]">
          <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-popover px-4 pb-2">
            <DrawerTitle>{title}</DrawerTitle>
            <DrawerDescription className="sr-only">{description}</DrawerDescription>
            {actions}
          </div>
          {body}
        </DrawerContent>
      </Drawer>
    );
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger render={trigger}>{face}</PopoverTrigger>
      <PopoverContent align="end" className="w-[26rem] max-w-[calc(100vw-1.5rem)] gap-0 p-0">
        <div className="flex items-center gap-2 border-b px-4 py-2">
          <PopoverTitle className="text-sm leading-tight">{title}</PopoverTitle>
          <PopoverDescription className="sr-only">{description}</PopoverDescription>
          {actions}
        </div>
        <div className="max-h-[min(34rem,70dvh)] overflow-y-auto">{body}</div>
      </PopoverContent>
    </Popover>
  );
}
