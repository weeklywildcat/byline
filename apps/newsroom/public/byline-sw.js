/**
 * Byline's service worker: it shows pushed notifications and opens them.
 * It caches nothing and handles no page requests.
 */
const ADMIN = "/admin";
const API = "/api/byline";
/** Only ever a path on this newsroom. */
const local = (url) => (typeof url === "string" && url.startsWith("/") && !url.startsWith("//") && !url.includes("\\") ? url : ADMIN);
const post = (path, body) => fetch(`${API}${path}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let message = {};
  try { message = event.data.json(); } catch { /* shown as a plain notice below */ }
  event.waitUntil(Promise.all([
    // Every push shows something: Safari withdraws permission from a site whose pushes do not.
    self.registration.showNotification(message.title || "Byline", {
      body: message.body || "Something new in the newsroom.",
      tag: message.tag || undefined,
      renotify: Boolean(message.tag),
      icon: "/app-icons/icon-192.png",
      data: { id: message.id, url: local(message.url) }
    }),
    "setAppBadge" in self.navigator && Number.isInteger(message.unread) ? self.navigator.setAppBadge(message.unread).catch(() => undefined) : undefined,
    self.clients.matchAll({ type: "window" }).then((windows) => windows.forEach((client) => client.postMessage({ type: "byline:notification" })))
  ]));
});

/** Asks an open Byline window to navigate itself (so unsaved work is guarded). False when it does not answer. */
function offer(client, url) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(false), 600);
    channel.port1.onmessage = () => { clearTimeout(timer); resolve(true); };
    client.postMessage({ type: "byline:open", url }, [channel.port2]);
  });
}

/** One window goes there: the one in front first, and no other is moved. */
async function open(url) {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const rank = (client) => (client.focused ? 0 : client.visibilityState === "visible" ? 1 : 2);
  for (const client of [...windows].sort((a, b) => rank(a) - rank(b))) {
    if (await offer(client, url)) return client.focus();
  }
  return self.clients.openWindow(url);
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { id, url } = event.notification.data || {};
  event.waitUntil(Promise.all([open(local(url)), id ? post("/notifications/read", { ids: [id] }) : undefined]));
});

/** The browser replaced the subscription: tell the newsroom the new one. */
self.addEventListener("pushsubscriptionchange", (event) => {
  if (!event.oldSubscription) return;
  event.waitUntil((async () => {
    const next = event.newSubscription || await self.registration.pushManager.subscribe(event.oldSubscription.options);
    await post("/push/subscribe", { subscription: next.toJSON() });
    await post("/push/unsubscribe", { endpoint: event.oldSubscription.endpoint });
  })());
});
