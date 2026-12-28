import { isArticleBlockType, isPrivilegedBlockType } from "@byline/article-body";
import { createAbsolutePositionFromRelativePosition, Map as YMap, XmlElement, XmlText, type AbstractType, type Doc, type RelativePosition } from "yjs";
import { BODY_ROOT } from "./binding";

/**
 * Reading a shared document without an editor: its passages (the body's
 * top-level nodes) in order, each with an id that lasts as long as the
 * passage does. The id is the Yjs item that holds the node, so it survives
 * every edit, move of its neighbours and reload, and is never reused.
 */
export type SharedPassage = { id: string; type: string; blockType: string | null; fields: Record<string, unknown> | null };

const STATE_PREFIX = "bf:";

function blockFields(node: XmlElement | XmlText): Record<string, unknown> | null {
  const state = node.getAttribute("__state") as unknown;
  if (!(state instanceof YMap)) return null;
  const fields: Record<string, unknown> = {};
  for (const [key, value] of state.entries()) {
    if (key.startsWith(STATE_PREFIX)) fields[key.slice(STATE_PREFIX.length)] = value instanceof YMap ? value.toJSON() : value;
  }
  return Object.keys(fields).length ? fields : null;
}

export function sharedPassages(doc: Doc): SharedPassage[] {
  const passages: SharedPassage[] = [];
  for (const { insert } of doc.get(BODY_ROOT, XmlText).toDelta() as Array<{ insert?: unknown }>) {
    if (!(insert instanceof XmlText) && !(insert instanceof XmlElement)) continue;
    const item = insert._item;
    if (!item) continue;
    const fields = blockFields(insert);
    passages.push({
      id: `${item.id.client}:${item.id.clock}`,
      type: String(insert.getAttribute("__type") ?? ""),
      blockType: typeof fields?.blockType === "string" ? fields.blockType : null,
      fields
    });
  }
  return passages;
}

/** The passage someone's cursor is in, from the position their browser shares. */
export function cursorPassage(doc: Doc, position: RelativePosition | null | undefined): string | null {
  if (!position) return null;
  const root = doc.get(BODY_ROOT, XmlText) as unknown as AbstractType<unknown>;
  let type: AbstractType<unknown> | null = createAbsolutePositionFromRelativePosition(position, doc)?.type ?? null;
  while (type?._item && type._item.parent !== root) type = type._item.parent as AbstractType<unknown>;
  return type?._item ? `${type._item.id.client}:${type._item.id.clock}` : null;
}

const stable = (value: unknown): string => JSON.stringify(value, (_key, entry: unknown) =>
  entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => (a < b ? -1 : 1))) : entry);

/** Every editor-only block and what it says. Equal before and after an update means the update left them alone. */
export function privilegedFingerprint(doc: Doc): string {
  return sharedPassages(doc)
    .filter((passage) => passage.blockType !== null && isArticleBlockType(passage.blockType) && isPrivilegedBlockType(passage.blockType))
    .map((passage) => stable(passage.fields)).sort().join("\n");
}
