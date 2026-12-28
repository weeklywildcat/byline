/** The newsroom's interface font: each account's own choice, kept as a Payload Preference. */
export const INTERFACE_FONT_PREFERENCES_KEY = "byline:appearance:preferences:v1";

export type InterfaceFont = "geist" | "system";

/** The device's own UI font (San Francisco, Segoe UI, Roboto). */
export const SYSTEM_FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

/** Anything but an explicit "system" is Geist, the default. */
export function resolveInterfaceFont(value: unknown): InterfaceFont {
  return (value as { font?: unknown } | null | undefined)?.font === "system" ? "system" : "geist";
}
