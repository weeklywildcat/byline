import * as decoding from "lib0/decoding";
import { WebsocketProvider } from "y-websocket";
import { applyUpdate, decodeSnapshot, decodeUpdate, parseUpdateMeta, type Doc } from "yjs";
import { MESSAGE_PERSISTED, MESSAGE_SESSION, type SessionFacts, MESSAGE_NEWS, type CollabNews } from "./protocol";

/**
 * The browser side of a Story's shared document: y-websocket (Lexical's
 * documented provider) plus Byline's two extra messages. Used by the Story
 * screen and by the integration tests, so both exercise the same code.
 *
 * Status:
 * - `connecting`: not yet in sync with the server.
 * - `saving`: this browser has changes the server hasn't stored yet.
 * - `saved`: everything this browser wrote is stored in PostgreSQL.
 * - `offline`: disconnected; changes stay in memory and are sent on reconnect.
 * - `closed`: the server ended the session for good (signed out, access
 *   removed, the draft replaced); `reason` says why.
 *
 * Nothing is written to IndexedDB or localStorage: a private draft doesn't
 * outlive the tab on a shared device.
 */
export type CollabStatus =
  | { state: "connecting" | "saving" | "saved" | "offline" }
  | { state: "closed"; code: number; reason: string };

export type StoryConnection = {
  provider: WebsocketProvider;
  status(): CollabStatus;
  session(): SessionFacts | null;
  onStatus(listener: (status: CollabStatus) => void): () => void;
  onSession(listener: (facts: SessionFacts) => void): () => void;
  /** Suggestions, comments or alternative drafts of this Story changed. */
  onNews(listener: (news: CollabNews) => void): () => void;
  /** Resolves once everything written so far is stored (or rejects when the session closes). */
  whenSaved(): Promise<void>;
  /**
   * Connect, once the editor is bound to the document. `carry` is what an
   * earlier connection in this tab hadn't stored (it survives an editor
   * remount); it has to arrive after binding, or the editor never sees it.
   */
  start(carry?: Uint8Array | null): void;
  destroy(): void;
};

export type ConnectOptions = {
  /** Base URL: absolute `ws(s)://…/api/byline/collab`, or a same-origin path. */
  url: string;
  storyId: number;
  generation: string;
  doc: Doc;
  /** `main` (the working draft) or `alt:<id>` (an alternative draft). */
  draft?: string;
  WebSocketPolyfill?: typeof WebSocket;
};

function socketBase(url: string): string {
  if (/^wss?:\/\//.test(url)) return url;
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss:" : "ws:"}//${host}${url.startsWith("/") ? url : `/${url}`}`;
}

/** Whether the server's stored state covers every change this browser made (and any carried over from a remount). */
function covers(stored: Map<number, number>, pending: Map<number, number>): boolean {
  for (const [client, clock] of pending) if ((stored.get(client) ?? 0) < clock) return false;
  return true;
}

/** Record the clocks an update reaches, per client. */
function track(pending: Map<number, number>, update: Uint8Array) {
  for (const [client, clock] of parseUpdateMeta(update).to) pending.set(client, Math.max(pending.get(client) ?? 0, clock));
}

type Ranges = Map<number, Array<[start: number, end: number]>>;

/** Deletions in an update, which its clocks say nothing about. */
function trackDeletions(pending: Ranges, update: Uint8Array) {
  for (const [client, ranges] of decodeUpdate(update).ds.clients) {
    pending.set(client, [...(pending.get(client) ?? []), ...ranges.map((range): [number, number] => [range.clock, range.clock + range.len])]);
  }
}

/** Remove acknowledged deletions from the ones still waiting. */
function settleDeletions(pending: Ranges, client: number, start: number, end: number) {
  const left = (pending.get(client) ?? []).flatMap(([from, to]): Array<[number, number]> => {
    if (end <= from || start >= to) return [[from, to]];
    return [...(from < start ? [[from, start] as [number, number]] : []), ...(to > end ? [[end, to] as [number, number]] : [])];
  });
  if (left.length) pending.set(client, left);
  else pending.delete(client);
}

export function connectStory(options: ConnectOptions): StoryConnection {
  const { doc } = options;
  const provider = new WebsocketProvider(socketBase(options.url), String(options.storyId), doc, {
    connect: false,
    disableBc: true,
    params: { generation: options.generation, draft: options.draft ?? "main" },
    ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill } : {}),
    maxBackoffTime: 10_000
  });
  const stored = new Map<number, number>();
  const pending = new Map<number, number>();
  const pendingDeletions: Ranges = new Map();
  let facts: SessionFacts | null = null;
  let closed: Extract<CollabStatus, { state: "closed" }> | null = null;
  let last: CollabStatus = { state: "connecting" };
  const statusListeners = new Set<(status: CollabStatus) => void>();
  const sessionListeners = new Set<(facts: SessionFacts) => void>();
  const newsListeners = new Set<(news: CollabNews) => void>();
  const waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  const compute = (): CollabStatus => {
    if (closed) return closed;
    if (!provider.wsconnected) return { state: provider.wsconnecting || !provider.synced ? (last.state === "offline" ? "offline" : "connecting") : "offline" };
    if (!provider.synced) return { state: "connecting" };
    return { state: covers(stored, pending) && !pendingDeletions.size ? "saved" : "saving" };
  };
  const update = () => {
    const next = compute();
    if (next.state === "saved" || next.state === "closed") {
      for (const waiter of waiters) next.state === "saved" ? waiter.resolve() : waiter.reject(new Error((next as { reason: string }).reason));
      waiters.clear();
    }
    if (JSON.stringify(next) === JSON.stringify(last)) return;
    last = next;
    for (const listener of statusListeners) listener(next);
  };

  provider.messageHandlers[MESSAGE_PERSISTED] = (_encoder, decoder) => {
    const { sv, ds } = decodeSnapshot(decoding.readVarUint8Array(decoder));
    for (const [client, clock] of sv) stored.set(client, Math.max(stored.get(client) ?? 0, clock));
    for (const [client, ranges] of ds.clients) for (const range of ranges) settleDeletions(pendingDeletions, client, range.clock, range.clock + range.len);
    update();
  };
  provider.messageHandlers[MESSAGE_SESSION] = (_encoder, decoder) => {
    facts = JSON.parse(decoding.readVarString(decoder)) as SessionFacts;
    for (const listener of sessionListeners) listener(facts);
  };
  provider.messageHandlers[MESSAGE_NEWS] = (_encoder, decoder) => {
    const news = decoding.readVarString(decoder) as CollabNews;
    for (const listener of newsListeners) listener(news);
  };
  provider.on("status", ({ status }) => {
    if (status === "disconnected" && !closed) last = { state: "offline" };
    update();
  });
  provider.on("sync", () => update());
  // 44xx closes are final (y-websocket won't retry): the person must act.
  provider.on("closed", (event) => {
    closed = { state: "closed", code: event.code, reason: event.reason || "The shared draft closed." };
    update();
  });
  doc.on("update", (change: Uint8Array, origin: unknown) => {
    if (origin === provider) return;
    track(pending, change);
    trackDeletions(pendingDeletions, change);
    update();
  });

  return {
    start(carry) {
      // The sync handshake sends whatever part of it the server lacks.
      if (carry) applyUpdate(doc, carry, "carry");
      provider.connect();
    },
    provider,
    status: () => last,
    session: () => facts,
    onStatus(listener) {
      statusListeners.add(listener);
      return () => statusListeners.delete(listener);
    },
    onSession(listener) {
      sessionListeners.add(listener);
      return () => sessionListeners.delete(listener);
    },
    onNews(listener) {
      newsListeners.add(listener);
      return () => newsListeners.delete(listener);
    },
    whenSaved() {
      const now = compute();
      if (now.state === "saved") return Promise.resolve();
      if (now.state === "closed") return Promise.reject(new Error(now.reason));
      return new Promise((resolve, reject) => waiters.add({ resolve, reject }));
    },
    destroy() {
      for (const waiter of waiters) waiter.reject(new Error("Closed."));
      waiters.clear();
      statusListeners.clear();
      sessionListeners.clear();
      newsListeners.clear();
      provider.destroy();
    }
  };
}
