import type { CollectionConfig } from "payload";
import { nobody } from "../access/user";

/**
 * One browser or installed app that asked to be sent this account's
 * notifications (Web Push).
 *
 * The endpoint and keys let the server message that one device, so they are
 * never readable or writable through the REST API: a person lists, adds and
 * removes their own devices through `/api/byline/push/*` (`newsroom/push.ts`).
 */
export const PushSubscriptions: CollectionConfig = {
  slug: "push-subscriptions",
  labels: { singular: "Push subscription", plural: "Push subscriptions" },
  admin: { hidden: true },
  lockDocuments: false,
  access: { read: nobody, create: nobody, update: nobody, delete: nobody },
  fields: [
    { name: "user", type: "relationship", relationTo: "users", required: true, index: true },
    { name: "endpoint", type: "text", required: true, unique: true, index: true, maxLength: 1000 },
    { name: "p256dh", type: "text", required: true, maxLength: 200 },
    { name: "auth", type: "text", required: true, maxLength: 100 },
    { name: "label", type: "text", maxLength: 80 }
  ]
};
