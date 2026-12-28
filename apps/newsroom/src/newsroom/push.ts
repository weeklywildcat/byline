import { APIError, type Payload, type PayloadRequest } from "payload";
import webpush from "web-push";
import { relationId } from "../access/user";
import { isPushEndpoint, type PushMessage } from "../domain/notifications";
import type { ScreenContext } from "./screen-models";

/**
 * Web Push: the devices an account has turned on, and sending to them. Which
 * notifications push, and when, is decided in `notifications.ts`.
 *
 * Needs a VAPID key pair (`BYLINE_VAPID_PUBLIC_KEY`, `BYLINE_VAPID_PRIVATE_KEY`;
 * `npx web-push generate-vapid-keys`). Without one, push is simply off.
 */

/** An account's newest devices are kept; an older one is forgotten when another is added. */
const DEVICE_LIMIT = 8;

type Id = number | string;
const system = (req?: PayloadRequest) => ({ req, depth: 0, overrideAccess: true as const });

export function pushKeys(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.BYLINE_VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.BYLINE_VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const origin = process.env.BYLINE_NEWSROOM_URL?.trim() ?? "";
  // Push services require a contact: a mailto: or the newsroom's https address.
  const subject = process.env.BYLINE_VAPID_SUBJECT?.trim() || (origin.startsWith("https://") ? origin : "mailto:newsroom@weeklywildcat.com");
  return { publicKey, privateKey, subject };
}

export const pushConfigured = () => pushKeys() !== null;

export type StoredSubscription = { id: Id; endpoint: string; p256dh: string; auth: string };
export type PushTransport = (subscription: StoredSubscription, message: PushMessage, options: { ttlSeconds: number; urgent: boolean }) => Promise<void>;

export const webPushTransport: PushTransport = async (subscription, message, { ttlSeconds, urgent }) => {
  const keys = pushKeys();
  if (!keys) throw new Error("Web Push is not configured.");
  await webpush.sendNotification(
    { endpoint: subscription.endpoint, keys: { p256dh: subscription.p256dh, auth: subscription.auth } },
    JSON.stringify(message),
    { vapidDetails: keys, TTL: ttlSeconds, urgency: urgent ? "high" : "normal", timeout: 10_000 }
  );
};

/** The push service says this device no longer exists. */
const gone = (error: unknown) => [404, 410].includes((error as { statusCode?: number })?.statusCode ?? 0);

/**
 * Sends one message to each device. A device the service has dropped is
 * forgotten. Throws only when nothing was delivered and something may work
 * later, so the job retries without repeating a delivery.
 */
export async function sendToDevices(
  payload: Payload, devices: readonly StoredSubscription[], message: PushMessage,
  options: { ttlSeconds: number; urgent: boolean; transport?: PushTransport; req?: PayloadRequest }
): Promise<number> {
  const transport = options.transport ?? webPushTransport;
  let sent = 0;
  let failure: unknown = null;
  for (const device of devices) {
    try {
      // A stored endpoint is checked again: the server posts to it.
      if (!isPushEndpoint(device.endpoint)) throw Object.assign(new Error("Unknown push service."), { statusCode: 410 });
      await transport(device, message, options);
      sent += 1;
    } catch (error) {
      if (!gone(error)) failure = error;
      // Forgetting a dead device is tidying: failing to must not resend what the others already got.
      else await payload.delete({ collection: "push-subscriptions", where: { id: { equals: device.id } }, ...system(options.req) })
        .catch((cause: unknown) => payload.logger.warn({ err: cause, msg: "Could not forget a push device." }));
    }
  }
  if (!sent && failure) throw failure;
  return sent;
}

export async function devicesFor(payload: Payload, userId: Id, req?: PayloadRequest): Promise<StoredSubscription[]> {
  const { docs } = await payload.find({ collection: "push-subscriptions", where: { user: { equals: userId } }, pagination: false, ...system(req) });
  return docs as unknown as StoredSubscription[];
}

/** Which of these accounts have at least one device. */
export async function usersWithDevices(payload: Payload, userIds: readonly Id[], req?: PayloadRequest): Promise<Set<string>> {
  if (!userIds.length) return new Set();
  const { docs } = await payload.find({ collection: "push-subscriptions", where: { user: { in: [...userIds] } }, pagination: false, select: { user: true }, ...system(req) });
  return new Set(docs.map((row) => String(relationId(row.user))));
}

/* ------------------------------------------------------------------- devices */

export type PushDevice = { id: number; label: string; addedAt: string; endpoint: string };
export type PushStatus = { configured: boolean; publicKey: string | null; devices: PushDevice[] };

/** The signed-in person's own devices. The endpoint lets the browser find which one it is. */
export async function pushStatus(ctx: ScreenContext): Promise<PushStatus> {
  const keys = pushKeys();
  const { docs } = await ctx.req.payload.find({ collection: "push-subscriptions", where: { user: { equals: ctx.user.id } }, sort: "-updatedAt", pagination: false, ...system(ctx.req) });
  return {
    configured: keys !== null,
    publicKey: keys?.publicKey ?? null,
    devices: docs.map((row) => ({ id: Number(row.id), label: row.label || "A device", addedAt: String(row.createdAt), endpoint: row.endpoint }))
  };
}

const base64url = (value: unknown, max: number) => (typeof value === "string" && value.length <= max && /^[A-Za-z0-9_+/=-]+$/.test(value) ? value : null);

/**
 * Adds this browser to the signed-in account. An endpoint belongs to one
 * account at a time, so a shared computer sends to whoever turned it on last.
 */
export async function saveSubscription(ctx: ScreenContext, raw: unknown): Promise<PushStatus> {
  if (!pushConfigured()) throw new APIError("Push notifications aren't set up for this newsroom yet.", 409);
  const input = (raw && typeof raw === "object" ? raw : {}) as { subscription?: { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } }; label?: unknown };
  const endpoint = input.subscription?.endpoint;
  const p256dh = base64url(input.subscription?.keys?.p256dh, 200);
  const auth = base64url(input.subscription?.keys?.auth, 100);
  if (!isPushEndpoint(endpoint) || !p256dh || !auth) throw new APIError("This browser sent a subscription Byline can't use.", 400);
  const label = typeof input.label === "string" ? input.label.trim().slice(0, 80) : "";
  const { payload } = ctx.req;
  const data = { user: Number(ctx.user.id), endpoint, p256dh, auth, ...(label ? { label } : {}) };
  const existing = await payload.find({ collection: "push-subscriptions", where: { endpoint: { equals: endpoint } }, limit: 1, ...system(ctx.req) });
  if (existing.docs[0]) await payload.update({ collection: "push-subscriptions", id: existing.docs[0].id, data, ...system(ctx.req) });
  else await payload.create({ collection: "push-subscriptions", data, ...system(ctx.req) });
  const mine = await payload.find({ collection: "push-subscriptions", where: { user: { equals: ctx.user.id } }, sort: "-updatedAt", pagination: false, select: {}, ...system(ctx.req) });
  const extra = mine.docs.slice(DEVICE_LIMIT).map((row) => row.id);
  if (extra.length) await payload.delete({ collection: "push-subscriptions", where: { id: { in: extra } }, ...system(ctx.req) });
  return pushStatus(ctx);
}

/**
 * Removes a device: one of the person's own by id, or the browser they are
 * using by its endpoint, which only that browser knows (so signing in on a
 * shared computer can stop the last person's notifications).
 */
export async function removeSubscription(ctx: ScreenContext, raw: unknown): Promise<PushStatus> {
  const input = (raw && typeof raw === "object" ? raw : {}) as { id?: unknown; endpoint?: unknown };
  const id = Number(input.id);
  if (Number.isSafeInteger(id) && id > 0) {
    await ctx.req.payload.delete({ collection: "push-subscriptions", where: { and: [{ id: { equals: id } }, { user: { equals: ctx.user.id } }] }, ...system(ctx.req) });
  } else if (isPushEndpoint(input.endpoint)) {
    await ctx.req.payload.delete({ collection: "push-subscriptions", where: { endpoint: { equals: input.endpoint } }, ...system(ctx.req) });
  } else throw new APIError("Choose a device to remove.", 400);
  return pushStatus(ctx);
}

/** A test to the person's own devices, so they can see it arrive. */
export async function sendTestPush(ctx: ScreenContext, transport?: PushTransport): Promise<{ sent: number }> {
  if (!pushConfigured() && !transport) throw new APIError("Push notifications aren't set up for this newsroom yet.", 409);
  const devices = await devicesFor(ctx.req.payload, ctx.user.id, ctx.req);
  if (!devices.length) throw new APIError("Turn notifications on for this device first.", 409);
  const message: PushMessage = { id: 0, title: "Byline", body: "Notifications are on for this device.", tag: "byline-test", url: ctx.req.payload.config.routes.admin, unread: 0 };
  try {
    return { sent: await sendToDevices(ctx.req.payload, devices, message, { ttlSeconds: 300, urgent: true, transport, req: ctx.req }) };
  } catch (error) {
    ctx.req.payload.logger.warn({ err: error, msg: "Test push failed." });
    throw new APIError("The push service didn't accept the message. Turn notifications off and on again.", 409);
  }
}
