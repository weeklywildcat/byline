"use client";

import type { CollaborationHandle, EditorCollaboration, StoryCanvas } from "@byline/editor/client";
import type { ProposedChange } from "@byline/editor/passages";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import type { Doc } from "yjs";
import type { CollabStatus, StoryConnection } from "../../collab/client";
import type { CollabRole, SessionFacts } from "../../collab/protocol";
import type { CollabSession } from "../../collab/session";
import type { AlternativeView } from "../../writing/alternatives";
import type { SuggestionView } from "../../writing/suggestions";
import { ApiError, getJson, postJson, putJson } from "../story/api";
import type { WritingPanel } from "../story/story-view";
import { modesFor, type EditingMode } from "./modes";
import { createSuggestionSync, type SyncState } from "./suggestion-sync";

/**
 * Writing together on the Story screen (docs/collaborative-writing.md).
 *
 * The server says whether this Story is shared and what this person may do;
 * the editor asks for a share of the document each time Payload mounts it,
 * and this provider owns the connection behind it. When the editor remounts
 * (Payload does after some saves), anything not yet stored is carried into
 * the next connection, never dropped.
 *
 * Three ways to be in a Story: Writing changes the draft, Suggesting proposes
 * changes beside it, Viewing reads along with everyone's suggestions shown in
 * place. The server enforces what each person may do; the mode only decides
 * what the editor is bound to.
 *
 * Nothing is kept in IndexedDB or localStorage. Yjs and y-websocket load
 * only for a shared Story (./share.ts).
 */

export type { EditingMode };
export type Collaborator = { clientId: number; userId: number; name: string; color: string; avatar: string | null; mode: EditingMode; self: boolean; /** The passage their cursor is in. */ passage: string | null };
export type SuggestionList = { role: CollabRole; suggestions: SuggestionView[]; open: number };
type OpenAlternative = Extract<CollabSession, { enabled: true }> & { draft: string; alternative: AlternativeView };

export const suggestionsKey = (storyId: number | null) => ["story-suggestions", storyId] as const;
export const draftCommentsKey = (storyId: number | null) => ["story-draft-comments", storyId] as const;
export const alternativesKey = (storyId: number | null) => ["story-alternatives", storyId] as const;

export type ShownComment = { id: number; resolved: boolean; alternative: number | null };
export type StoryCollab = {
  session: CollabSession | undefined;
  /** The open shared document, once it has synced with the server. */
  doc: Doc | null;
  status: CollabStatus | null;
  facts: SessionFacts | null;
  collaborators: Collaborator[];
  mode: EditingMode;
  modes: EditingMode[];
  setMode: (mode: EditingMode) => Promise<void>;
  /** Suggesting: whether what this person suggested is stored. */
  suggesting: SyncState | null;
  suggestions: SuggestionList | null;
  /** What is on the article canvas, once it can be read. */
  canvas: StoryCanvas | null;
  /** The panel beside the article. */
  panel: WritingPanel | null;
  setPanel: (panel: WritingPanel | null) => void;
  /** Counts up each time someone asks to comment on the words they selected. */
  commentRequest: number;
  /** A comment someone asked to see from outside Write (Plan's Comments). A new object each time. */
  shownComment: ShownComment | null;
  /** Opens the draft the comment is on, then points the panel at it. */
  showComment: (comment: ShownComment) => Promise<void>;
  /** The person whose place in the article this browser follows. */
  following: number | null;
  follow: (clientId: number | null) => void;
  /** An alternative draft open in place of the Story's draft. */
  alternative: AlternativeView | null;
  openAlternative: (id: number | null) => Promise<void>;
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

/**
 * Whether this browser gets through to the collaboration process. A newsroom
 * without it, or without the proxy route, keeps writing one person at a time.
 */
async function canReach(url: string): Promise<boolean> {
  try {
    const response = await fetch(`${url.replace(/^ws/, "http")}/healthz`, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(4_000) });
    return response.ok && (await response.text()) === "ok";
  } catch {
    return false;
  }
}

export function StoryCollabProvider({ api, storyId, socket, userId, readOnly, possible, panel = null, onPanel, children }: { api: string; storyId: number | null; userId: number | null; readOnly: boolean; /** Writing together is available in this newsroom. */ possible: boolean; /** Where the collaboration process is reached. */ socket: string; panel?: WritingPanel | null; onPanel?: (panel: WritingPanel | null) => void; children: ReactNode }) {
  const queries = useQueryClient();
  const key = useMemo(() => ["story-collab", storyId], [storyId]);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => getJson<CollabSession>(api, `/byline/stories/${storyId}/collab${(await canReach(socket)) ? "" : "?reachable=0"}`),
    enabled: storyId != null,
    staleTime: Infinity,
    retry: 1
  });
  const main = query.data;
  const [other, setOther] = useState<OpenAlternative | null>(null);
  const session: CollabSession | undefined = main?.enabled && other ? other : main;
  const store = useMemo(createLiveStore, []);
  const carry = useRef<Uint8Array | null>(null);
  const [chosen, setChosen] = useState<EditingMode | null>(null);
  const [changed, setChanged] = useState(false);
  const [canvas, setCanvas] = useState<StoryCanvas | null>(null);
  const [following, setFollowing] = useState<number | null>(null);
  const [commentRequest, setCommentRequest] = useState(0);
  const [shownComment, setShownComment] = useState<ShownComment | null>(null);
  const panelRef = useRef(onPanel);
  panelRef.current = onPanel;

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
  const failed = possible && query.isError && !main;
  const version = useSyncExternalStore(store.subscribe, store.version, store.version);
  const live = store.get();
  const role: CollabRole = live?.connection.session()?.role ?? enabled?.role ?? "view";
  const draft = enabled && "draft" in enabled ? (enabled as OpenAlternative).draft : null;
  const modes = useMemo(() => modesFor(readOnly && role === "write" ? "view" : role, draft !== null), [draft, readOnly, role]);
  const mode = chosen && modes.includes(chosen) ? chosen : modes[0]!;
  const modeRef = useRef(mode);
  modeRef.current = mode;

  const suggested = useQuery({
    queryKey: suggestionsKey(storyId),
    queryFn: () => getJson<SuggestionList>(api, `/byline/stories/${storyId}/suggestions`),
    enabled: main?.enabled === true,
    staleTime: Infinity,
    retry: 1
  });
  const generation = enabled?.generation ?? null;
  const generationRef = useRef(generation);
  generationRef.current = generation;
  const sync = useMemo(() => createSuggestionSync({
    save: async (changes) => {
      const result = await putJson<SuggestionList & { ids: Array<number | null>; decided: Array<{ index: number; status: string }> }>(api, `/byline/stories/${storyId}/suggestions`, { generation: generationRef.current, changes });
      queries.setQueryData<SuggestionList>(suggestionsKey(storyId), (previous) => ({ role: previous?.role ?? "suggest", suggestions: result.suggestions, open: result.suggestions.length }));
      const conflicted = new Set(result.suggestions.filter((entry) => entry.status === "conflicted").map((entry) => entry.id));
      return { decided: result.decided, conflicted: result.ids.flatMap((id, index) => (id !== null && conflicted.has(id) ? [index] : [])) };
    },
    onRejected: (count) => toast.info(count === 1 ? "An editor turned down one of your suggestions, so it was taken out." : `An editor turned down ${count} of your suggestions, so they were taken out.`),
    isFinal: (error) => error instanceof ApiError && error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429
  }), [api, queries, storyId]);
  useEffect(() => sync.start(), [sync]);
  const syncState = useSyncExternalStore(sync.subscribe, sync.state, sync.state);

  const listRef = useRef(suggested.data);
  listRef.current = suggested.data;
  const viewing = useRef<{ replace: (changes: readonly ProposedChange[]) => void } | null>(null);
  /** This person's own suggestions in the draft that is open, as the server has them. */
  const own = useCallback((list: SuggestionList | undefined) => (list?.suggestions ?? []).filter((entry) => entry.status === "pending" && entry.can.edit && entry.changeset === null && entry.author.app === null && entry.generation === generationRef.current).map(asChange), []);
  const everyones = useCallback((list: SuggestionList | undefined) => (list?.suggestions ?? []).filter((entry) => entry.status === "pending" && entry.generation === generationRef.current).map(asChange), []);
  // Someone who starts in Suggesting (they may not write) begins with what they suggested before.
  const started = useRef<string | null>(null);
  if (suggested.data && generation && started.current !== generation) {
    started.current = generation;
    sync.reset(own(suggested.data));
  }
  useEffect(() => { viewing.current?.replace(everyones(suggested.data)); }, [everyones, suggested.data]);

  // A private copy starts from the suggestions already made, so they have to be here first.
  const copy = draft === null && mode !== "writing";
  const pending = (possible && storyId != null && !main) || (enabled !== null && (!runtime || (copy && suggested.isPending)));
  const binding = copy ? mode : "shared";
  const editor = useMemo<EditorCollaboration | "pending" | null>(() => {
    if (pending) return "pending";
    if (!enabled || !runtime || storyId == null) return null;
    return {
      wordsOnly: binding === "suggesting",
      onComment: () => { panelRef.current?.("comments"); setCommentRequest((count) => count + 1); },
      open(): CollaborationHandle {
        const { doc, connection, snapshot } = runtime.openShare({ url: enabled.url, storyId, generation: enabled.generation, ...(draft ? { draft } : {}) });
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
        provider.awareness.setLocalState({ name: "", color: "#1d4ed8", focusing: false, anchorPos: null, focusPos: null, awarenessData: { mode: modeRef.current } });
        const offNews = connection.onNews((news) => {
          if (news === "suggestions") { void queries.invalidateQueries({ queryKey: suggestionsKey(storyId) }); if (binding === "suggesting") sync.recheck(); }
          else if (news === "comments") void queries.invalidateQueries({ queryKey: draftCommentsKey(storyId) });
          else void queries.invalidateQueries({ queryKey: alternativesKey(storyId) });
        });
        const role = () => connection.session()?.role ?? enabled.role;
        const open = () => live.synced && connection.status().state !== "closed";
        return {
          doc,
          provider: provider as never,
          name: "",
          color: "#1d4ed8",
          // The Story form is read-only to someone who may only suggest; the server decides what they may do here.
          editable: () => open() && (binding === "suggesting" ? role() !== "view" : binding === "shared" && !readOnly && role() === "write" && modeRef.current === "writing"),
          synced: () => live.synced,
          onCanvas: setCanvas,
          ...(binding === "shared" ? {} : {
            suggesting: {
              initial: binding === "suggesting" ? sync.current() : everyones(listRef.current),
              onSession: (copy) => { if (binding === "suggesting") sync.attach(copy); else viewing.current = copy; },
              onRefused: () => toast.info("Photos, embeds and other blocks can’t be suggested. Switch to Writing to change them, or leave a comment.", { id: "suggest-blocks" })
            }
          }),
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
            offNews();
            connection.destroy();
            doc.destroy();
            if (store.get() === live) store.set(null);
          }
        };
      }
    };
  }, [binding, draft, enabled, everyones, pending, queries, readOnly, runtime, store, storyId, sync]);

  const status = live?.connection.status() ?? null;
  const facts = live?.connection.session() ?? null;
  const collaborators = useMemo(() => (live ? collaboratorsOf(live, userId, runtime) : []), [live, runtime, userId, version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving with changes the server hasn't stored asks first (the browser's own prompt).
  useEffect(() => {
    const unsent = binding === "suggesting" && syncState.state !== "saved";
    if (!unsent && (!status || (status.state !== "saving" && status.state !== "offline" && status.state !== "connecting"))) return undefined;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [binding, status, syncState]);

  const setMode = useCallback(async (next: EditingMode) => {
    if (next === modeRef.current) return;
    // Suggestions are stored before the copy they were typed in goes away.
    if (modeRef.current === "suggesting") await sync.flush();
    if (next !== "writing" && generationRef.current) {
      const list = await queries.fetchQuery({ queryKey: suggestionsKey(storyId), queryFn: () => getJson<SuggestionList>(api, `/byline/stories/${storyId}/suggestions`), staleTime: 0 });
      if (next === "suggesting") sync.reset(own(list));
    }
    setChosen(next);
    modeRef.current = next;
    store.get()?.connection.provider.awareness.setLocalStateField("awarenessData", { mode: next });
    store.bump();
  }, [api, own, queries, store, storyId, sync]);

  const whenSaved = useCallback(async (timeoutMs = 10_000) => {
    await sync.flush();
    const current = store.get();
    if (!current) return;
    await Promise.race([
      current.connection.whenSaved(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Your latest changes haven't reached the server yet. Check your connection and try again.")), timeoutMs))
    ]);
  }, [store, sync]);

  const openAlternative = useCallback(async (id: number | null) => {
    await whenSaved();
    const next = id === null ? null : await postJson<OpenAlternative>(api, `/byline/stories/${storyId}/alternatives/${id}/open`, {});
    setFollowing(null);
    setChosen(null);
    setOther(next);
  }, [api, storyId, whenSaved]);
  const openedAlternative = other?.alternative.id ?? null;
  const showComment = useCallback(async ({ id, resolved, alternative }: ShownComment) => {
    if (alternative !== openedAlternative) await openAlternative(alternative);
    setShownComment({ id, resolved, alternative });
  }, [openAlternative, openedAlternative]);
  // Leaving writing together, or a restore, closes the alternative that was open beside it.
  useEffect(() => { if (!main?.enabled) setOther(null); }, [main?.enabled]);

  const setEnabled = useCallback(async (next: boolean) => {
    if (storyId == null) return;
    // Turning it off saves what the server has. If this browser still holds something it doesn't, stop here rather than drop it.
    if (!next) await whenSaved();
    const result = await postJson<CollabSession>(api, `/byline/stories/${storyId}/collab`, { enabled: next });
    queries.setQueryData(key, result);
  }, [api, key, queries, storyId, whenSaved]);

  const reload = useCallback(() => { void query.refetch(); }, [query]);
  const setPanel = useCallback((next: WritingPanel | null) => panelRef.current?.(next), []);

  const doc = live?.synced ? live.doc : null;
  const writing = doc !== null && role === "write" && !readOnly && mode === "writing" && status?.state !== "closed";
  const blocked = pending || (enabled !== null && !writing);
  const value = useMemo<StoryCollab>(() => ({
    session, doc, status, facts, collaborators, mode, modes, setMode, whenSaved, setEnabled, reload, editor, readOnly: blocked, failed, changed,
    suggesting: binding === "suggesting" ? syncState : null, suggestions: suggested.data ?? null, canvas, panel, setPanel, commentRequest, shownComment, showComment, following, follow: setFollowing,
    alternative: main?.enabled ? other?.alternative ?? null : null, openAlternative
  }), [binding, blocked, canvas, changed, collaborators, commentRequest, doc, editor, facts, failed, following, main?.enabled, mode, modes, openAlternative, other, panel, reload, session, setEnabled, setMode, setPanel, showComment, shownComment, status, suggested.data, syncState, whenSaved]);
  return <Context value={value}>{children}</Context>;
}

const asChange = (entry: SuggestionView): ProposedChange => ({ passages: entry.passages, after: entry.after, base: entry.base, proposed: entry.proposed });

function collaboratorsOf(live: Live, selfUserId: number | null, runtime: typeof import("./share") | null): Collaborator[] {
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
      mode: data.mode === "viewing" || data.mode === "suggesting" ? data.mode : "writing", self: clientId === self,
      passage: clientId === self ? null : runtime?.cursorPassage(live.doc, state.focusPos as never) ?? null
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
