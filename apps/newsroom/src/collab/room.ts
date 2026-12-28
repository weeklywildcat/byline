import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate, removeAwarenessStates } from "y-protocols/awareness";
import { writeSyncStep1, writeSyncStep2, writeUpdate } from "y-protocols/sync";
import { applyUpdate, Doc, encodeStateAsUpdate, encodeStateVector } from "yjs";
import { COLLAB_LIMITS } from "./config";
import { privilegedFingerprint } from "@byline/editor/collab";
import { appendUpdate, CollabDocumentRetired, compact, updatesAfter, type CollabDocumentRow, type StoredUpdate, type UpdateAttribution } from "./db";
import { alreadyHas, checkUpdate, CLOSE, MESSAGE_AWARENESS, MESSAGE_QUERY_AWARENESS, MESSAGE_SYNC, persistedMessage, readAwareness, sessionMessage, stampIdentity, SYNC_STEP1, SYNC_STEP2, SYNC_UPDATE, writeAwareness, type CollabRole, type Identity } from "./protocol";

/**
 * One loaded shared document and the sockets editing it.
 *
 * Every incoming update is checked, written to PostgreSQL, then applied and
 * broadcast, in arrival order (one queue per room). Only after the write does
 * the sender get an acknowledgement, so "Saved" in the browser means stored.
 * Checkpoints (Payload drafts) and compaction run from here, off the write
 * path.
 */

export type Socket = {
  send(data: Uint8Array): void;
  close(code: number, reason: string): void;
  readonly bufferedAmount: number;
};

export type Connection = {
  socket: Socket;
  identity: Identity;
  attribution: UpdateAttribution;
  editor: boolean;
  /** Awareness client ids this socket owns. A client id belongs to one socket. */
  clients: Set<number>;
  window: { start: number; messages: number; bytes: number };
};

export type RoomStore = {
  append(documentId: number, update: Uint8Array, attribution: UpdateAttribution): Promise<number>;
  /** Updates another process stored after `seq`. */
  since(documentId: number, seq: number): Promise<StoredUpdate[]>;
  compact(documentId: number, snapshot: Uint8Array, seq: number): Promise<void>;
  checkpoint(storyId: number): Promise<{ seq: number; version: number | null } | null>;
};

export type RoomOptions = {
  row: CollabDocumentRow;
  doc: Doc;
  seq: number;
  nodeTypes: ReadonlySet<string>;
  store: RoomStore;
  onEmpty: (room: Room) => void;
  log?: (message: string, detail?: Record<string, unknown>) => void;
};

export class Room {
  readonly row: CollabDocumentRow;
  readonly doc: Doc;
  readonly awareness: Awareness;
  readonly connections = new Set<Connection>();
  private queue: Promise<void> = Promise.resolve();
  private seq: number;
  /** A copy a staff writer's update is tried on first, so a change to an editor-only block is refused before it is stored. */
  private trial: Doc | null = null;
  private sinceCompaction = 0;
  private dirtySince: number | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private unloadTimer: ReturnType<typeof setTimeout> | null = null;
  private checkpointing: Promise<void> | null = null;
  lastCheckpoint: { seq: number; version: number | null } | null;
  closed = false;

  constructor(private readonly options: RoomOptions) {
    this.row = options.row;
    this.doc = options.doc;
    this.seq = options.seq;
    this.lastCheckpoint = options.row.materializedSeq ? { seq: options.row.materializedSeq, version: options.row.materializedVersion } : null;
    this.awareness = new Awareness(this.doc);
    // The server has no cursor of its own.
    this.awareness.setLocalState(null);
    this.doc.on("update", (update: Uint8Array, origin: unknown) => this.broadcastUpdate(update, origin));
    this.awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
      const changed = [...added, ...updated, ...removed];
      const message = encoding.createEncoder();
      encoding.writeVarUint(message, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(message, encodeAwarenessUpdate(this.awareness, changed));
      this.broadcast(encoding.toUint8Array(message), origin as Connection | null);
    });
  }

  get storyId() {
    return this.row.storyId;
  }

  join(connection: Connection, role: CollabRole): void {
    if (this.unloadTimer) {
      clearTimeout(this.unloadTimer);
      this.unloadTimer = null;
    }
    this.connections.add(connection);
    this.send(connection, sessionMessage({ role, generation: this.row.generation, documentId: this.row.id, schema: this.row.schemaVersion, checkpoint: this.lastCheckpoint }));
    // Sync step 1 from the server, then the current awareness.
    const step1 = encoding.createEncoder();
    encoding.writeVarUint(step1, MESSAGE_SYNC);
    writeSyncStep1(step1, this.doc);
    this.send(connection, encoding.toUint8Array(step1));
    const states = [...this.awareness.getStates().keys()];
    if (states.length) {
      const message = encoding.createEncoder();
      encoding.writeVarUint(message, MESSAGE_AWARENESS);
      encoding.writeVarUint8Array(message, encodeAwarenessUpdate(this.awareness, states));
      this.send(connection, encoding.toUint8Array(message));
    }
  }

  leave(connection: Connection): void {
    if (!this.connections.delete(connection)) return;
    if (connection.clients.size) removeAwarenessStates(this.awareness, [...connection.clients], null);
    if (!this.connections.size) {
      this.unloadTimer = setTimeout(() => this.options.onEmpty(this), COLLAB_LIMITS.unloadAfterMs);
      this.unloadTimer.unref?.();
    }
  }

  /** A message from a socket. Never throws; problems close that socket. */
  receive(connection: Connection, data: Uint8Array): void {
    if (this.closed) return;
    if (!this.withinLimits(connection, data.byteLength)) {
      connection.socket.close(CLOSE.rateLimited, "Too many changes at once. Reconnecting.");
      return;
    }
    try {
      const decoder = decoding.createDecoder(data);
      const type = decoding.readVarUint(decoder);
      if (type === MESSAGE_SYNC) this.receiveSync(connection, decoder);
      else if (type === MESSAGE_AWARENESS) this.receiveAwareness(connection, decoding.readVarUint8Array(decoder));
      else if (type === MESSAGE_QUERY_AWARENESS) {
        const message = encoding.createEncoder();
        encoding.writeVarUint(message, MESSAGE_AWARENESS);
        encoding.writeVarUint8Array(message, encodeAwarenessUpdate(this.awareness, [...this.awareness.getStates().keys()]));
        this.send(connection, encoding.toUint8Array(message));
      } else connection.socket.close(CLOSE.invalid, "Unknown message.");
    } catch {
      connection.socket.close(CLOSE.invalid, "Malformed message.");
    }
  }

  private withinLimits(connection: Connection, bytes: number): boolean {
    const now = Date.now();
    if (now - connection.window.start > COLLAB_LIMITS.windowMs) connection.window = { start: now, messages: 0, bytes: 0 };
    connection.window.messages += 1;
    connection.window.bytes += bytes;
    return connection.window.messages <= COLLAB_LIMITS.messagesPerWindow && connection.window.bytes <= COLLAB_LIMITS.bytesPerWindow;
  }

  private receiveSync(connection: Connection, decoder: decoding.Decoder): void {
    const step = decoding.readVarUint(decoder);
    if (step === SYNC_STEP1) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, MESSAGE_SYNC);
      writeSyncStep2(reply, this.doc, decoding.readVarUint8Array(decoder));
      this.send(connection, encoding.toUint8Array(reply));
      return;
    }
    if (step !== SYNC_STEP2 && step !== SYNC_UPDATE) {
      connection.socket.close(CLOSE.invalid, "Unknown sync message.");
      return;
    }
    const update = decoding.readVarUint8Array(decoder);
    const check = checkUpdate(update, { nodeTypes: this.options.nodeTypes, editor: connection.editor, maxBytes: COLLAB_LIMITS.maxUpdateBytes });
    if (!check.ok) {
      this.options.log?.("Refused a collaborative update", { story: this.storyId, user: connection.identity.userId, reason: check.reason });
      connection.socket.close(check.code, check.reason);
      return;
    }
    if (check.empty || alreadyHas(this.doc, update)) {
      // Nothing new (a client answering sync step 1 with what the server already has).
      if (connection.identity.role === "write") this.send(connection, persistedMessage(this.doc, update));
      return;
    }
    if (connection.identity.role !== "write") {
      // Suggesting and viewing never change the accepted document, whatever the client sends.
      connection.socket.close(CLOSE.forbidden, "You can't change this draft directly.");
      return;
    }
    this.enqueue(connection, update);
  }

  /** Store, then apply and broadcast, then acknowledge, strictly in arrival order. */
  private enqueue(connection: Connection, update: Uint8Array): void {
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      try {
        if (!connection.editor && !this.permitted(update)) {
          this.options.log?.("Refused a change to an editor-only block", { story: this.storyId, user: connection.identity.userId });
          connection.socket.close(CLOSE.forbidden, "Only editors can change an editor's note or interactive. Reload to keep writing.");
          return;
        }
        const seq = await this.options.store.append(this.row.id, update, connection.attribution);
        // Something else wrote in between (a server edit): take it in first, in order.
        if (seq > this.seq + 1) await this.catchUp(seq - 1);
        this.apply(update, connection);
        this.seq = Math.max(this.seq, seq);
        this.send(connection, persistedMessage(this.doc, update));
        this.sinceCompaction += 1;
        this.markDirty();
        if (this.sinceCompaction >= COLLAB_LIMITS.compactEvery) void this.compactNow();
      } catch (error) {
        if (error instanceof CollabDocumentRetired) {
          this.retire("This draft was replaced. Reload to keep writing.");
          return;
        }
        this.options.log?.("Could not store a collaborative update", { story: this.storyId, error: String(error) });
        // Unacknowledged: the client keeps the change and resends it when it reconnects.
        connection.socket.close(CLOSE.overloaded, "Saving is unavailable. Reconnecting.");
      }
    });
  }

  private apply(update: Uint8Array, origin: unknown): void {
    applyUpdate(this.doc, update, origin);
    if (this.trial) applyUpdate(this.trial, update);
  }

  /** Whether a staff writer's update leaves every editor-only block exactly as it was. */
  private permitted(update: Uint8Array): boolean {
    if (!this.trial) {
      this.trial = new Doc();
      applyUpdate(this.trial, encodeStateAsUpdate(this.doc));
    }
    applyUpdate(this.trial, update);
    if (privilegedFingerprint(this.trial) === privilegedFingerprint(this.doc)) return true;
    this.trial.destroy();
    this.trial = null;
    return false;
  }

  /** Apply updates stored by someone other than this room, up to `upTo`. Runs inside the queue. */
  private async catchUp(upTo = Number.MAX_SAFE_INTEGER): Promise<void> {
    for (const entry of await this.options.store.since(this.row.id, this.seq)) {
      if (entry.seq > upTo) break;
      this.apply(entry.update, null);
      this.seq = entry.seq;
    }
  }

  /** The server changed the document itself (an accepted suggestion, an app's edit): show it to everyone here. */
  noteAppended(seq: number): void {
    this.queue = this.queue.then(async () => {
      if (this.closed || seq <= this.seq) return;
      try {
        await this.catchUp();
        this.markDirty();
      } catch (error) {
        this.options.log?.("Could not load stored changes", { story: this.storyId, error: String(error) });
      }
    });
  }

  private receiveAwareness(connection: Connection, update: Uint8Array): void {
    if (update.byteLength > COLLAB_LIMITS.maxAwarenessBytes) {
      connection.socket.close(CLOSE.tooLarge, "Cursor update too large.");
      return;
    }
    const entries = readAwareness(update);
    if (!entries) {
      connection.socket.close(CLOSE.invalid, "Malformed cursor update.");
      return;
    }
    // y-websocket re-sends every awareness change it hears, other people's included: those echoes are dropped, never trusted or
    // claimed. A connection speaks only for its own clients, and only with something newer than the room already has.
    const own = entries.filter((entry) => {
      if ([...this.connections].some((other) => other !== connection && other.clients.has(entry.clientID))) return false;
      if (!connection.clients.has(entry.clientID) && entry.clock <= (this.awareness.meta.get(entry.clientID)?.clock ?? -1)) return false;
      connection.clients.add(entry.clientID);
      return true;
    });
    if (!own.length) return;
    applyAwarenessUpdate(this.awareness, writeAwareness(own.map((entry) => ({ ...entry, state: stampIdentity(entry.state, connection.identity) }))), connection);
  }

  private broadcastUpdate(update: Uint8Array, origin: unknown): void {
    const message = encoding.createEncoder();
    encoding.writeVarUint(message, MESSAGE_SYNC);
    writeUpdate(message, update);
    this.broadcast(encoding.toUint8Array(message), origin as Connection | null);
  }

  private broadcast(message: Uint8Array, except: Connection | null): void {
    for (const connection of this.connections) if (connection !== except) this.send(connection, message);
  }

  private send(connection: Connection, message: Uint8Array): void {
    // A socket that cannot keep up is closed rather than buffered without bound; it resyncs on reconnect.
    if (connection.socket.bufferedAmount > 16 * 1024 * 1024) {
      connection.socket.close(CLOSE.overloaded, "Connection too slow. Reconnecting.");
      return;
    }
    try {
      connection.socket.send(message);
    } catch {
      this.leave(connection);
    }
  }

  private markDirty(): void {
    const now = Date.now();
    this.dirtySince ??= now;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => void this.checkpoint(), COLLAB_LIMITS.checkpointIdleMs);
    this.idleTimer.unref?.();
    if (!this.maxTimer) {
      this.maxTimer = setTimeout(() => void this.checkpoint(), COLLAB_LIMITS.checkpointMaxMs);
      this.maxTimer.unref?.();
    }
  }

  /** Materialize into a Payload draft (the same fence submit and publish use). */
  async checkpoint(): Promise<void> {
    if (this.checkpointing) return this.checkpointing;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    this.idleTimer = this.maxTimer = null;
    if (this.dirtySince === null) return;
    this.dirtySince = null;
    this.checkpointing = (async () => {
      try {
        // Wait for every update already queued to be stored.
        await this.queue;
        const result = await this.options.store.checkpoint(this.storyId);
        if (result) this.noteCheckpoint(result);
      } catch (error) {
        this.options.log?.("Checkpoint failed", { story: this.storyId, error: String(error) });
        this.dirtySince ??= Date.now();
      } finally {
        this.checkpointing = null;
      }
    })();
    return this.checkpointing;
  }

  noteCheckpoint(result: { seq: number; version: number | null }): void {
    this.lastCheckpoint = result;
    for (const connection of this.connections) this.send(connection, sessionMessage({ role: connection.identity.role, generation: this.row.generation, documentId: this.row.id, schema: this.row.schemaVersion, checkpoint: result }));
  }

  private async compactNow(): Promise<void> {
    this.sinceCompaction = 0;
    await this.queue;
    const size = encodeStateAsUpdate(this.doc);
    if (size.byteLength > COLLAB_LIMITS.maxDocumentBytes) this.options.log?.("Collaborative document is very large", { story: this.storyId, bytes: size.byteLength });
    try {
      await this.options.store.compact(this.row.id, size, this.seq);
    } catch (error) {
      this.options.log?.("Compaction failed", { story: this.storyId, error: String(error) });
    }
  }

  /** The document was replaced (restore, collaboration turned off): everyone reloads. */
  retire(reason: string): void {
    this.closed = true;
    for (const connection of this.connections) connection.socket.close(CLOSE.retired, reason);
    this.connections.clear();
  }

  /** Graceful shutdown: finish stored writes, checkpoint, then ask clients to reconnect later. */
  async shutdown(): Promise<void> {
    await this.queue;
    await this.checkpoint();
    await this.compactNow();
    this.closed = true;
    for (const connection of this.connections) connection.socket.close(CLOSE.restarting, "Byline is restarting. Your changes are saved.");
    this.connections.clear();
    this.awareness.destroy();
    this.trial?.destroy();
    this.trial = null;
  }

  /** The clocks the server holds (for tests and diagnostics). */
  stateVector(): Uint8Array {
    return encodeStateVector(this.doc);
  }

  /** Settle the write queue (tests). */
  flush(): Promise<void> {
    return this.queue;
  }
}

export function storeFor(db: Parameters<typeof appendUpdate>[0], checkpoint: RoomStore["checkpoint"]): RoomStore {
  return {
    append: (documentId, update, attribution) => appendUpdate(db, documentId, update, attribution),
    since: (documentId, seq) => updatesAfter(db, documentId, seq),
    compact: (documentId, snapshot, seq) => compact(db, documentId, snapshot, seq),
    checkpoint
  };
}
