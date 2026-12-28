import type { CollabRole } from "../../collab/protocol";

/** The three ways to be in a Story (docs/collaborative-writing.md#modes). */
export type EditingMode = "writing" | "suggesting" | "viewing";

/** What each role may do, its usual one first. */
export function modesFor(role: CollabRole, alternative: boolean): EditingMode[] {
  if (role === "write") return alternative ? ["writing", "viewing"] : ["writing", "suggesting", "viewing"];
  return role === "suggest" && !alternative ? ["suggesting", "viewing"] : ["viewing"];
}
