import type { PushStatus } from "../../newsroom/push";

/**
 * This browser's side of Web Push. Everything is feature detection: nothing
 * asks which browser or system this is.
 */
export const PUSH_WORKER = "/byline-sw.js";

/** `install-first`: iPhone and iPad only offer push to a site opened from the Home Screen. */
export type PushSupport = "ready" | "install-first" | "unsupported";

export function pushSupport(): PushSupport {
  if (typeof window === "undefined") return "unsupported";
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "ready";
  return (navigator as Navigator & { standalone?: boolean }).standalone === false ? "install-first" : "unsupported";
}

export async function pushRequest(api: string, path: string, body?: unknown): Promise<PushStatus> {
  const response = await fetch(`${api}/byline/push${path}`, body === undefined
    ? { credentials: "same-origin", cache: "no-store" }
    : { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = (await response.json().catch(() => ({}))) as PushStatus & { message?: string };
  if (!response.ok) throw new Error(result.message || "Byline couldn't reach the newsroom. Try again.");
  return result;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "ready") return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

const keyBytes = (base64url: string) => Uint8Array.from(atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=")), (char) => char.charCodeAt(0));

/** A name the person can recognise in their list of devices. */
export function deviceLabel(): string {
  const touch = window.matchMedia("(pointer: fine)").matches ? false : window.matchMedia("(any-pointer: coarse)").matches;
  const kind = touch ? (Math.min(window.screen.width, window.screen.height) < 600 ? "Phone" : "Tablet") : "Computer";
  return window.matchMedia("(display-mode: standalone)").matches ? `${kind} (installed app)` : `${kind} (browser)`;
}

/** Call from a click: asking for permission needs the person's gesture. */
export async function enablePush(api: string, publicKey: string): Promise<PushStatus> {
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked. Allow them for Byline in your browser or device settings.");
  await navigator.serviceWorker.register(PUSH_WORKER, { scope: "/" });
  const registration = await navigator.serviceWorker.ready;
  const subscription = (await registration.pushManager.getSubscription()) ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  return pushRequest(api, "/subscribe", { subscription: subscription.toJSON(), label: deviceLabel() });
}

/** Stops this browser receiving, without needing the newsroom. Returns the endpoint it had. */
export async function unsubscribeBrowser(): Promise<string | null> {
  const subscription = await currentSubscription();
  if (!subscription) return null;
  await subscription.unsubscribe();
  return subscription.endpoint;
}

export const forgetDevice = (api: string, endpoint: string) => pushRequest(api, "/unsubscribe", { endpoint });

/** Stops this browser's pushes: here first, so it holds even if the server can't be reached. */
export async function disablePush(api: string): Promise<PushStatus | null> {
  const endpoint = await unsubscribeBrowser();
  return endpoint ? forgetDevice(api, endpoint) : null;
}
