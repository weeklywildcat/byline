import type { ServerProps } from "payload";
import { INTERFACE_FONT_PREFERENCES_KEY, resolveInterfaceFont, type InterfaceFont } from "../../domain/interface-font";

/** The signed-in account's saved font. A failed read shows the default rather than breaking the newsroom. */
export async function interfaceFontFor(payload: ServerProps["payload"] | undefined, user: ServerProps["user"]): Promise<InterfaceFont> {
  if (!payload || !user) return "geist";
  try {
    const { docs } = await payload.find({
      collection: "payload-preferences", depth: 0, limit: 1, pagination: false, overrideAccess: true,
      where: { and: [{ key: { equals: INTERFACE_FONT_PREFERENCES_KEY } }, { "user.relationTo": { equals: "users" } }, { "user.value": { equals: user.id } }] }
    });
    return resolveInterfaceFont(docs[0]?.value);
  } catch (error) {
    payload.logger.error({ err: error, msg: "Could not read the interface font preference." });
    return "geist";
  }
}
