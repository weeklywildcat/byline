import * as decoding from "lib0/decoding";
import { WebsocketProvider } from "y-websocket";
import { applyUpdate, decodeStateVector, parseUpdateMeta, type Doc } from "yjs";
import { MESSAGE_PERSISTED, MESSAGE_SESSION, type SessionFacts } from "./protocol";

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
  /** Resolves once everything written so far is stored (or rejects when the session closes). */
  whenSaved(): Promise<void>;
  destroy(): void;
};

export type ConnectOptions = {
  /** Base URL: absolute `ws(s)://…/api/byline/collab`, or a same-origin path. */
  url: string;
  storyId: number;
  generation: string;
  doc: Doc;
  WebSocketPolyfill?: typeof WebSocket;
  /** State carried over from this tab's previous connection (unsaved changes survive an editor remount). */
  initialState?: Uint8Array | null;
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

export function connectStory(options: ConnectOptions): StoryConnection {
  const { doc } = options;
  const provider = new WebsocketProvider(socketBase(options.url), String(options.storyId), doc, {
    connect: false,
    disableBc: true,
    params: { generation: options.generation },
    ...(options.WebSocketPolyfill ? { WebSocketPolyfill: options.WebSocketPolyfill } : {}),
    maxBackoffTime: 10_000
  });
  const stored = new Map<number, number>();
  const pending = new Map<number, number>();
  let facts: SessionFacts | null = null;
  let closed: Extract<CollabStatus, { state: "closed" }> | null = null;
  let last: CollabStatus = { state: "connecting" };
  const statusListeners = new Set<(status: CollabStatus) => void>();
  const sessionListeners = new Set<(facts: SessionFacts) => void>();
  const waiters = new Set<{ resolve: () => void; reject: (error: Error) => void }>();

  const compute = (): CollabStatus => {
    if (closed) return closed;
    if (!provider.wsconnected) return { state: provider.wsconnecting || !provider.synced ? (last.state === "offline" ? "offline" : "connecting") : "offline" };
    if (!provider.synced) return { state: "connecting" };
    return { state: covers(stored, pending) ? "saved" : "saving" };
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
    for (const [client, clock] of decodeStateVector(decoding.readVarUint8Array(decoder))) stored.set(client, Math.max(stored.get(client) ?? 0, clock));
    update();
  };
  provider.messageHandlers[MESSAGE_SESSION] = (_encoder, decoder) => {
    facts = JSON.parse(decoding.readVarString(decoder)) as SessionFacts;
    for (const listener of sessionListeners) listener(facts);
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
    update();
  });

  // Applied as if it came from the server, so it isn't re-sent as a new change; the sync handshake sends whatever the server lacks.
  if (options.initialState) {
    applyUpdate(doc, options.initialState, provider);
    track(pending, options.initialState);
  }
  provider.connect();
  return {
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
      provider.destroy();
    }
  };
}
