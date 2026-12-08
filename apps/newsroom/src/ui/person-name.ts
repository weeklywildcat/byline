/**
 * How the newsroom names a person on screen. Pure, so the sign-in page, the
 * account menu and the welcome tour share one definition.
 */

/**
 * The first name to greet an account by: the first word of its name, without
 * surrounding punctuation. Null when there is nothing a person would call
 * themselves (an empty name, an email address used as a name, a stray symbol),
 * so the greeting falls back to "Welcome to Byline."
 */
export function firstName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const first = name.trim().split(/\s+/)[0] ?? "";
  if (first.includes("@")) return null;
  const cleaned = first.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (!cleaned || !/\p{L}/u.test(cleaned) || cleaned.length > 40) return null;
  return cleaned;
}

/** The first letter of the first and last words of a name, upper-cased; "?" for an empty name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const first = Array.from(words[0]!)[0] ?? "";
  const last = words.length > 1 ? (Array.from(words[words.length - 1]!)[0] ?? "") : "";
  return (first + last).toLocaleUpperCase();
}
