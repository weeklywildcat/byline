import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { ContentAny, ContentBinary, ContentDoc, ContentEmbed, ContentJSON, decodeUpdate, encodeStateVector, Item, type Doc } from "yjs";
import { COLLAB_FIELDS, DOCUMENT_ROOTS, EDITOR_ONLY_FIELDS, FIELDS_ROOT } from "./fields";

/**
 * The wire protocol: y-protocols' sync and awareness messages, unchanged, so
 * y-websocket (Lexical's documented provider) works as is; plus one Byline
 * message, the durable acknowledgement. And the checks every incoming
 * document update passes before it is stored.
 */

export const MESSAGE_SYNC = 0;
export const MESSAGE_AWARENESS = 1;
export const MESSAGE_AUTH = 2;
export const MESSAGE_QUERY_AWARENESS = 3;
/** Byline: the server's state vector after a durable write. A client is saved when this covers its own clock. */
export const MESSAGE_PERSISTED = 7;
/** Byline: the room's facts for this connection (role, generation, checkpoint). */
export const MESSAGE_SESSION = 8;

export const SYNC_STEP1 = 0;
export const SYNC_STEP2 = 1;
export const SYNC_UPDATE = 2;

/** Close codes. 44xx: y-websocket does not reconnect (the user must act); others: it retries. */
export const CLOSE = {
  unauthenticated: 4401,
  forbidden: 4403,
  notFound: 4404,
  staleGeneration: 4409,
  retired: 4410,
  tooLarge: 4413,
  invalid: 4422,
  schema: 4426,
  rateLimited: 4029,
  overloaded: 4030,
  restarting: 1012
} as const;

export type CollabRole = "write" | "suggest" | "view";

export function persistedMessage(doc: Doc): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_PERSISTED);
  encoding.writeVarUint8Array(encoder, encodeStateVector(doc));
  return encoding.toUint8Array(encoder);
}

export type SessionFacts = { role: CollabRole; generation: string; documentId: number; schema: number; checkpoint: { seq: number; version: number | null } | null };

export function sessionMessage(facts: SessionFacts): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, MESSAGE_SESSION);
  encoding.writeVarString(encoder, JSON.stringify(facts));
  return encoding.toUint8Array(encoder);
}

export type UpdateCheck = { ok: true; empty: boolean } | { ok: false; code: number; reason: string };

/**
 * Structural checks on a document update before it is stored: only the
 * Story's own top-level types, only known Story fields (editor-only fields
 * from editors), only node types the Story editor registers, and no
 * sub-documents, binary or embedded objects. The semantic check (the Story
 * editor can read the whole document) runs on every checkpoint.
 */
export function checkUpdate(update: Uint8Array, options: { nodeTypes: ReadonlySet<string>; editor: boolean; maxBytes: number }): UpdateCheck {
  if (update.byteLength > options.maxBytes) return { ok: false, code: CLOSE.tooLarge, reason: "That change is too large to save in one piece." };
  let decoded: ReturnType<typeof decodeUpdate>;
  try {
    decoded = decodeUpdate(update);
  } catch {
    return { ok: false, code: CLOSE.invalid, reason: "Malformed update." };
  }
  const empty = decoded.structs.length === 0 && decoded.ds.clients.size === 0;
  for (const struct of decoded.structs) {
    if (!(struct instanceof Item)) continue;
    const { content, parent, parentSub } = struct;
    if (content instanceof ContentDoc || content instanceof ContentBinary || content instanceof ContentEmbed || content instanceof ContentJSON) {
      return { ok: false, code: CLOSE.invalid, reason: "Unsupported content in update." };
    }
    if (typeof parent === "string") {
      if (!(DOCUMENT_ROOTS as readonly string[]).includes(parent)) return { ok: false, code: CLOSE.invalid, reason: `Unknown document part “${String(parent).slice(0, 40)}”.` };
      if (parent === FIELDS_ROOT) {
        if (parentSub === null || !(COLLAB_FIELDS as readonly string[]).includes(parentSub)) return { ok: false, code: CLOSE.invalid, reason: "Unknown story field." };
        if (!options.editor && (EDITOR_ONLY_FIELDS as readonly string[]).includes(parentSub)) return { ok: false, code: CLOSE.forbidden, reason: "Only editors can change that field." };
      }
    }
    if (parentSub === "__type" && content instanceof ContentAny) {
      const type = content.arr[0];
      if (typeof type !== "string" || !options.nodeTypes.has(type)) return { ok: false, code: CLOSE.invalid, reason: "Unknown editor node type." };
    }
  }
  return { ok: true, empty };
}

/** An awareness update's entries (y-protocols format). */
export type AwarenessEntry = { clientID: number; clock: number; state: Record<string, unknown> | null };

export function readAwareness(update: Uint8Array): AwarenessEntry[] | null {
  try {
    const decoder = decoding.createDecoder(update);
    const count = decoding.readVarUint(decoder);
    if (count > 256) return null;
    const entries: AwarenessEntry[] = [];
    for (let i = 0; i < count; i += 1) {
      const clientID = decoding.readVarUint(decoder);
      const clock = decoding.readVarUint(decoder);
      const state = JSON.parse(decoding.readVarString(decoder)) as unknown;
      if (state !== null && (typeof state !== "object" || Array.isArray(state))) return null;
      entries.push({ clientID, clock, state: state as Record<string, unknown> | null });
    }
    return entries;
  } catch {
    return null;
  }
}

export function writeAwareness(entries: readonly AwarenessEntry[]): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, entries.length);
  for (const entry of entries) {
    encoding.writeVarUint(encoder, entry.clientID);
    encoding.writeVarUint(encoder, entry.clock);
    encoding.writeVarString(encoder, JSON.stringify(entry.state));
  }
  return encoding.toUint8Array(encoder);
}

export type Identity = { userId: number; name: string; color: string; avatar: string | null; role: CollabRole };

/**
 * A client's cursor state with its identity replaced by the server's. Only
 * the cursor anchors, focus and the person's chosen editing mode (clamped to
 * what their role allows) come from the client.
 */
export function stampIdentity(state: Record<string, unknown> | null, identity: Identity): Record<string, unknown> | null {
  if (state === null) return null;
  const data = (state.awarenessData && typeof state.awarenessData === "object" ? state.awarenessData : {}) as Record<string, unknown>;
  const requested = data.mode === "suggesting" || data.mode === "viewing" || data.mode === "writing" ? data.mode : "writing";
  const mode = identity.role === "write" ? requested : identity.role === "suggest" ? (requested === "viewing" ? "viewing" : "suggesting") : "viewing";
  const keep = (value: unknown) => (value === undefined ? null : value);
  return {
    anchorPos: keep(state.anchorPos),
    focusPos: keep(state.focusPos),
    focusing: state.focusing === true,
    name: identity.name,
    color: identity.color,
    awarenessData: { userId: identity.userId, avatar: identity.avatar, mode }
  };
}

/** Distinct, accessible cursor colors (AA against white text labels), chosen by account id so a person keeps theirs. */
export const COLLABORATOR_COLORS = ["#1d4ed8", "#b91c1c", "#047857", "#7c3aed", "#b45309", "#0e7490", "#be185d", "#4d7c0f", "#9333ea", "#c2410c"] as const;
export function collaboratorColor(userId: number): string {
  return COLLABORATOR_COLORS[Math.abs(userId) % COLLABORATOR_COLORS.length]!;
}
