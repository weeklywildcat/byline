"use client";

import type { CollaborationHandle, EditorCollaboration } from "@byline/editor/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Doc } from "yjs";
import type { CollabStatus, StoryConnection } from "../../collab/client";
import type { SessionFacts } from "../../collab/protocol";
import type { CollabSession } from "../../collab/session";
import { getJson, postJson } from "../story/api";

/**
 * Writing together on the Story screen (docs/collaborative-writing.md).
 *
 * The server says whether this Story is shared and what this person may do;
 * the editor asks for a share of the document each time Payload mounts it,
 * and this provider owns the connection behind it. When the editor remounts
 * (Payload does after some saves), anything not yet stored is carried into
 * the next connection, never dropped.
 *
 * Nothing is kept in IndexedDB or localStorage. Yjs and y-websocket load
 * only for a shared Story (./share.ts).
 */

export type Collaborator = { clientId: number; userId: number; name: string; color: string; avatar: string | null; mode: EditingMode; self: boolean };
export type EditingMode = "writing" | "viewing";

export type StoryCollab = {
  session: CollabSession | undefined;
  /** The open shared document, once it has synced with the server. */
  doc: Doc | null;
  status: CollabStatus | null;
  facts: SessionFacts | null;
  collaborators: Collaborator[];
  mode: EditingMode;
  setMode: (mode: EditingMode) => void;
  /** Resolves when everything this browser wrote is stored (for publish and submit). */
  whenSaved: (timeoutMs?: number) => Promise<void>;
  setEnabled: (enabled: boolean) => Promise<void>;
  reload: () => void;
  editor: EditorCollaboration | "pending" | null;
  /** The article may not be typed in here now: still finding out, still connecting, only viewing, or the session ended. */
  readOnly: boolean;
  /** Byline couldn't find out whether this Story is shared, so nothing is editable until it can. */
  failed: boolean;
  /** Something was written in the shared draft since this page opened (so a published Story has unpublished changes). */
  changed: boolean;
};

const Context = createContext<StoryCollab | null>(null);

export function useStoryCollab(): StoryCollab | null {
  return use(Context);
}

/** True when this Story's content comes from a shared document. */
export function useCollaborative(): boolean {
  return useStoryCollab()?.session?.enabled === true;
}

/** One editor mount's document and connection. `synced` turns true at the first sync and stays (offline edits are kept and sent later). */
type Live = { doc: Doc; connection: StoryConnection; synced: boolean };

/** A tiny external store, so the header, fields and editor read one connection's state without prop drilling. */
function createLiveStore() {
  let live: Live | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => live,
    version: () => version,
    set(next: Live | null) {
      live = next;
      version += 1;
      for (const listener of listeners) listener();
    },
    bump() {
      version += 1;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}

export function StoryCollabProvider({ api, storyId, userId, readOnly, possible, children }: { api: string; storyId: number | null; userId: number | null; readOnly: boolean; /** Writing together is available in this newsroom. */ possible: boolean; children: ReactNode }) {
  const queries = useQueryClient();
  const key = useMemo(() => ["story-collab", storyId], [storyId]);
  const query = useQuery({
    queryKey: key,
    queryFn: () => getJson<CollabSession>(api, `/byline/stories/${storyId}/collab`),
    enabled: storyId != null,
    staleTime: Infinity,
    retry: 1
  });
  const session = query.data;
  const store = useMemo(createLiveStore, []);
  const carry = useRef<Uint8Array | null>(null);
  const [mode, setModeState] = useState<EditingMode>("writing");
  const modeRef = useRef(mode);
  const [changed, setChanged] = useState(false);
  modeRef.current = mode;

  const enabled = session?.enabled === true ? session : null;
  const [runtime, setRuntime] = useState<typeof import("./share") | null>(null);
  useEffect(() => {
    if (!enabled || runtime) return;
    let cancelled = false;
    void import("./share").then((loaded) => { if (!cancelled) setRuntime(loaded); });
    return () => { cancelled = true; };
  }, [enabled, runtime]);
  // A new generation (a restore, collaboration turned back on) starts clean: the old draft's changes are already in its saved version.
  useEffect(() => { carry.current = null; }, [enabled?.generation]);

  // Until the server has answered, typing could go into a copy the shared draft is about to replace.
  const failed = possible && query.isError && !session;
  const pending = (possible && storyId != null && !session) || (enabled !== null && !runtime);
  const editor = useMemo<EditorCollaboration | "pending" | null>(() => {
    if (pending) return "pending";
    if (!enabled || !runtime || storyId == null) return null;
    return {
      open(): CollaborationHandle {
        const { doc, connection, snapshot } = runtime.openShare({ url: enabled.url, storyId, generation: enabled.generation });
        const live: Live = { doc, connection, synced: false };
        store.set(live);
        let firstCheckpoint: number | null | undefined;
        const offStatus = connection.onStatus((next) => {
          if (next.state === "saved" || next.state === "saving") live.synced = true;
          if (next.state === "saving") setChanged(true);
          store.bump();
        });
        const offSession = connection.onSession((facts) => {
          const seq = facts.checkpoint?.seq ?? null;
          if (firstCheckpoint === undefined) firstCheckpoint = seq;
          else if (seq !== firstCheckpoint) setChanged(true);
          store.bump();
        });
        const provider = connection.provider;
        provider.awareness.on("change", () => store.bump());
        const role = () => connection.session()?.role ?? enabled.role;
        return {
          doc,
          provider: provider as never,
          name: "",
          color: "#1d4ed8",
          editable: () => !readOnly && live.synced && role() === "write" && modeRef.current === "writing" && connection.status().state !== "closed",
          subscribe: (listener) => store.subscribe(listener),
          start() {
            connection.start(carry.current);
            carry.current = null;
          },
          close() {
            // Carry what isn't stored yet into the next mount's connection.
            if (connection.status().state !== "saved" && connection.status().state !== "closed") carry.current = snapshot();
            offStatus();
            offSession();
            connection.destroy();
            doc.destroy();
            if (store.get() === live) store.set(null);
          }
        };
      }
    };
  }, [enabled, pending, readOnly, runtime, store, storyId]);

  const version = useSyncExternalStore(store.subscribe, store.version, store.version);
  const live = store.get();
  const status = live?.connection.status() ?? null;
  const facts = live?.connection.session() ?? null;
  const collaborators = useMemo(() => (live ? collaboratorsOf(live, userId) : []), [live, userId, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with changes the server hasn't stored asks first (the browser's own prompt).
  useEffect(() => {
    if (!status || (status.state !== "saving" && status.state !== "offline" && status.state !== "connecting")) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  const setMode = useCallback((next: EditingMode) => {
    setModeState(next);
    modeRef.current = next;
    store.get()?.connection.provider.awareness.setLocalStateField("awarenessData", { mode: next });
    store.bump();
  }, [store]);

  const whenSaved = useCallback(async (timeoutMs = 10_000) => {
    const current = store.get();
    if (!current) return;
    await Promise.race([
      current.connection.whenSaved(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Your latest changes haven't reached the server yet. Check your connection and try again.")), timeoutMs))
    ]);
  }, [store]);

  const setEnabled = useCallback(async (next: boolean) => {
    if (storyId == null) return;
    // Turning it off saves what the server has. If this browser still holds something it doesn't, stop here rather than drop it.
    if (!next) await whenSaved();
    const result = await postJson<CollabSession>(api, `/byline/stories/${storyId}/collab`, { enabled: next });
    queries.setQueryData(key, result);
  }, [api, key, queries, storyId, whenSaved]);

  const reload = useCallback(() => { void query.refetch(); }, [query]);

  const doc = live?.synced ? live.doc : null;
  const writing = doc !== null && (facts?.role ?? enabled?.role) === "write" && mode === "writing" && status?.state !== "closed";
  const blocked = pending || (enabled !== null && !writing);
  const value = useMemo<StoryCollab>(() => ({ session, doc, status, facts, collaborators, mode, setMode, whenSaved, setEnabled, reload, editor, readOnly: blocked, failed, changed }), [blocked, changed, collaborators, doc, editor, facts, failed, mode, reload, session, setEnabled, setMode, status, whenSaved]);
  return <Context value={value}>{children}</Context>;
}

function collaboratorsOf(live: Live, selfUserId: number | null): Collaborator[] {
  const awareness = live.connection.provider.awareness;
  const self = awareness.clientID;
  const people: Collaborator[] = [];
  for (const [clientId, state] of awareness.getStates()) {
    const data = (state?.awarenessData ?? {}) as { userId?: number; avatar?: string | null; mode?: string };
    // Only server-stamped states carry an account; the browser's own local state shows once it echoes back.
    if (typeof data.userId !== "number" && clientId !== self) continue;
    // Your other tabs are still you.
    if (clientId !== self && data.userId === selfUserId) continue;
    people.push({
      clientId, userId: clientId === self ? selfUserId ?? -1 : data.userId ?? -1, name: typeof state.name === "string" && state.name ? state.name : "You",
      color: typeof state.color === "string" ? state.color : "#64748b", avatar: data.avatar ?? null,
      mode: data.mode === "viewing" ? "viewing" : "writing", self: clientId === self
    });
  }
  // One entry per person (several tabs are one collaborator), yourself first.
  const byUser = new Map<string, Collaborator>();
  for (const person of people) {
    const id = person.self ? "self" : String(person.userId);
    if (!byUser.has(id)) byUser.set(id, person);
  }
  return [...byUser.values()].sort((a, b) => Number(b.self) - Number(a.self) || a.name.localeCompare(b.name));
}
