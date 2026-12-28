import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";
import type { PostgresAdapter } from "@payloadcms/db-postgres";
import { createLocalReq, type Payload, type PayloadRequest } from "payload";
import { WebSocket, WebSocketServer } from "ws";
import { atLeast, requestUser, type NewsroomUser } from "../access/user";
import { userAvatarUrls } from "../newsroom/portraits";
import { collabRoleFor } from "./access";
import { allowedOrigins, COLLAB_LIMITS, COLLAB_PATH } from "./config";
import { REACHED_KEY } from "./settings";
import { activeDocument, COLLAB_CHANNEL, collabDb, readDocument, stillActive, type CollabDocumentRow, type CollabNotice } from "./db";
import { buildDoc, checkpointStory, storyEditor } from "./document";
import { CLOSE, collaboratorColor, type CollabRole, type Identity, newsMessage } from "./protocol";
import { Room, storeFor, type Connection } from "./room";
import { COLLAB_SCHEMA_VERSION } from "@byline/editor/collab";

/**
 * The collaboration process (docs/collaborative-writing.md): one WebSocket
 * endpoint, `/api/byline/collab/<story id>`, beside the newsroom on the same
 * origin. It speaks y-protocols to y-websocket in the browser and stores every
 * change in PostgreSQL before acknowledging it.
 *
 * Who may connect, and as what, is decided here from the newsroom session
 * cookie and story context, never from anything the client claims. Access is
 * checked again every 30 seconds and whenever another process announces a
 * change (LISTEN byline_collab), so a revoked session or a removed assignment
 * loses the socket.
 */

export type CollabServerOptions = {
  payload: Payload;
  port?: number;
  host?: string;
  origins?: Set<string>;
};

type Client = Connection & {
  ws: WebSocket;
  storyId: number;
  /** Which draft: `main` or `alt:<id>`. */
  key: string;
  room: Room | null;
  role: CollabRole;
  headers: Headers;
  alive: boolean;
};

const ROLE_CHANGED = 4001;

/** The dedicated connection that LISTENs (the adapter's own pg client type). */
type ListenClient = { query(text: string): Promise<unknown>; release(destroy?: boolean): void; on(event: "notification", listener: (message: { channel: string; payload?: string }) => void): unknown; on(event: "error", listener: (error: Error) => void): unknown };

export class CollabServer {
  readonly http: Server;
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: COLLAB_LIMITS.maxUpdateBytes + 64 * 1024, perMessageDeflate: false });
  private readonly rooms = new Map<number, Room>();
  private readonly loading = new Map<number, Promise<Room>>();
  private readonly clients = new Set<Client>();
  private readonly payload: Payload;
  private readonly origins: Set<string>;
  private nodeTypes: ReadonlySet<string> | null = null;
  private listener: ListenClient | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private stopping = false;

  constructor(private readonly options: CollabServerOptions) {
    this.payload = options.payload;
    this.origins = options.origins ?? allowedOrigins();
    this.http = createServer((request, response) => {
      // The second path is how a browser checks that the proxy routes here.
      if (request.url === "/healthz" || request.url === `${COLLAB_PATH}/healthz`) {
        response.writeHead(this.stopping ? 503 : 200, { "content-type": "text/plain", "access-control-allow-origin": "*", "cache-control": "no-store" }).end(this.stopping ? "stopping" : "ok");
        return;
      }
      response.writeHead(404).end();
    });
    this.http.on("upgrade", (request, socket, head) => this.upgrade(request, socket, head));
  }

  private reached = false;

  /** Once per process: two writes of the same key at once would collide. */
  private noteReached() {
    if (this.reached) return;
    this.reached = true;
    void this.payload.kv.set(REACHED_KEY, Date.now()).catch((error: unknown) => {
      this.reached = false;
      this.log("Could not note the connection", { error: String(error) });
    });
  }

  private log(message: string, detail: Record<string, unknown> = {}) {
    this.payload.logger.info({ msg: `[collab] ${message}`, ...detail });
  }

  async start(): Promise<number> {
    this.nodeTypes = new Set(storyEditor(this.payload)._nodes.keys());
    await this.listen();
    this.timers.push(setInterval(() => void this.recheckAll(), COLLAB_LIMITS.recheckMs));
    this.timers.push(setInterval(() => this.heartbeat(), 30_000));
    for (const timer of this.timers) timer.unref?.();
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(this.options.port ?? 0, this.options.host ?? "0.0.0.0", () => {
        this.http.off("error", reject);
        const address = this.http.address();
        resolve(typeof address === "object" && address ? address.port : 0);
      });
    });
  }

  /** Cross-process notices: a document retired, access changed, a checkpoint made elsewhere. */
  private async listen() {
    const pool = (this.payload.db as unknown as PostgresAdapter).pool;
    const client = (await pool.connect()) as unknown as ListenClient;
    client.on("notification", (message) => {
      if (message.channel !== COLLAB_CHANNEL || !message.payload) return;
      try {
        this.notice(JSON.parse(message.payload) as CollabNotice);
      } catch {
        // Ignore malformed notices.
      }
    });
    let ended = false;
    client.on("error", (error) => {
      if (ended) return;
      ended = true;
      const heard = this.listener === client;
      if (heard) this.listener = null;
      client.release(true);
      // Losing it while it was still being set up is reported by the query below.
      if (!heard || this.stopping) return;
      this.log("Notification connection lost", { error: String(error) });
      void this.listenAgain();
    });
    try {
      await client.query(`LISTEN ${COLLAB_CHANNEL}`);
    } catch (error) {
      if (!ended) client.release(true);
      ended = true;
      throw error;
    }
    this.listener = client;
  }

  /**
   * A database restart ends the connection notices arrive on. Until it is back
   * this process can't hear that access changed or a draft was replaced, so
   * everything it might have missed is read again.
   */
  private async listenAgain() {
    for (let wait = 250; !this.stopping; wait = Math.min(wait * 2, 10_000)) {
      await new Promise<void>((resolve) => { setTimeout(resolve, wait).unref(); });
      if (this.stopping) return;
      try {
        if (!this.listener) await this.listen();
        await this.catchUpAll();
        this.log("Notification connection restored");
        return;
      } catch (error) {
        this.log("Notification connection still down", { error: String(error) });
      }
    }
  }

  private async catchUpAll() {
    const open = [...this.rooms.keys()];
    if (open.length) {
      const active = await stillActive(await collabDb(this.payload), open);
      for (const documentId of open) this.notice(active.has(documentId) ? { type: "appended", documentId, seq: Number.MAX_SAFE_INTEGER } : { type: "retired", documentId });
    }
    await this.recheckAll();
    for (const news of ["suggestions", "comments", "drafts"] as const) {
      for (const client of this.clients) if (client.ws.readyState === WebSocket.OPEN) client.ws.send(newsMessage(news));
    }
  }

  private notice(notice: CollabNotice) {
    if (notice.type === "retired") {
      const room = this.rooms.get(notice.documentId);
      if (room) {
        room.retire("This draft was replaced. Reload to keep writing.");
        this.rooms.delete(notice.documentId);
      }
    } else if (notice.type === "appended") {
      this.rooms.get(notice.documentId)?.noteAppended(notice.seq);
    } else if (notice.type === "materialized") {
      this.rooms.get(notice.documentId)?.noteCheckpoint({ seq: notice.seq, version: notice.version });
    } else if (notice.type === "access") {
      for (const client of this.clients) if (client.storyId === notice.storyId) void this.recheck(client);
    } else if (notice.type === "news") {
      const message = newsMessage(notice.news);
      for (const client of this.clients) if (client.storyId === notice.storyId && client.ws.readyState === client.ws.OPEN) client.ws.send(message);
    }
  }

  private upgrade(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = new URL(request.url ?? "/", "http://collab.invalid");
    const prefix = `${COLLAB_PATH}/`;
    const storyId = url.pathname.startsWith(prefix) ? Number(url.pathname.slice(prefix.length)) : NaN;
    // A browser on another site can't open a socket with the newsroom's cookie.
    const origin = request.headers.origin;
    if (this.stopping || !Number.isInteger(storyId) || storyId <= 0 || !origin || !this.origins.has(origin)) {
      socket.write(`HTTP/1.1 ${this.stopping ? "503 Service Unavailable" : "403 Forbidden"}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (ws) => void this.accept(ws, request, storyId, url.searchParams.get("generation"), url.searchParams.get("draft") ?? "main"));
  }

  /** Authenticate and join, holding messages until the room is ready. Problems close the socket with a reason the browser shows. */
  private async accept(ws: WebSocket, request: IncomingMessage, storyId: number, generation: string | null, draft: string) {
    const pending: Uint8Array[] = [];
    let ready: Client | null = null;
    let closed = false;
    ws.binaryType = "nodebuffer";
    ws.on("message", (data: Buffer, isBinary) => {
      if (!isBinary) return ws.close(CLOSE.invalid, "Binary messages only.");
      const message = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (ready?.room) ready.room.receive(ready, message);
      else if (pending.length < 32) pending.push(message);
      else ws.close(CLOSE.overloaded, "Too many messages before the draft loaded.");
    });
    ws.on("close", () => {
      closed = true;
      if (ready) this.drop(ready);
    });
    ws.on("pong", () => {
      if (ready) ready.alive = true;
    });

    const headers = new Headers({ cookie: request.headers.cookie ?? "", origin: request.headers.origin ?? "", DisableAutologin: "true" });
    try {
      const authed = await this.authenticate(headers);
      if (!authed) return ws.close(CLOSE.unauthenticated, "Sign in again to keep writing.");
      const { req, user } = authed;
      const role = await collabRoleFor(req, storyId, draft);
      if (!role) return ws.close(CLOSE.forbidden, "You don't have access to this story.");
      const others = [...this.clients].filter((client) => client.identity.userId === Number(user.id)).length;
      if (others >= COLLAB_LIMITS.connectionsPerUser) return ws.close(CLOSE.overloaded, "This story is open in too many tabs.");

      const row = await activeDocument(await collabDb(this.payload), storyId, draft);
      if (!row) return ws.close(CLOSE.notFound, "This story isn't being written together.");
      if (generation && generation !== row.generation) return ws.close(CLOSE.staleGeneration, "This draft was replaced. Reload to keep writing.");
      if (row.schemaVersion !== COLLAB_SCHEMA_VERSION) return ws.close(CLOSE.schema, "Byline was updated. Reload to keep writing.");
      const room = await this.room(row);
      if (room.connections.size >= COLLAB_LIMITS.connectionsPerDocument) return ws.close(CLOSE.overloaded, "Too many people have this story open.");
      if (closed) return;

      const identity = await this.identity(req, user, role);
      const client: Client = {
        ws, storyId, key: draft, room, role, headers, alive: true, identity,
        socket: ws as unknown as Client["socket"],
        attribution: { actor: identity.userId, origin: "direct" },
        editor: atLeast(user, "editor"),
        clients: new Set(),
        window: { start: Date.now(), messages: 0, bytes: 0 }
      };
      this.clients.add(client);
      ready = client;
      room.join(client, role);
      // Proof that the proxy routes browsers here, which app tools need before they start a shared draft.
      this.noteReached();
      for (const message of pending.splice(0)) room.receive(client, message);
    } catch (error) {
      this.log("Could not open a collaboration socket", { story: storyId, error: String(error) });
      if (!closed) ws.close(CLOSE.overloaded, "The shared draft is unavailable. Reconnecting.");
    }
  }

  private async authenticate(headers: Headers): Promise<{ req: PayloadRequest; user: NewsroomUser } | null> {
    const { user } = await this.payload.auth({ headers, canSetHeaders: false });
    if (!user || user.collection !== "users") return null;
    const req = await createLocalReq({ user: user as never }, this.payload);
    const newsroom = requestUser(req);
    return newsroom ? { req, user: newsroom } : null;
  }

  private async identity(req: PayloadRequest, user: NewsroomUser, role: CollabRole): Promise<Identity> {
    const account = await this.payload.findByID({ collection: "users", id: user.id, depth: 0, overrideAccess: true, select: { name: true, linkedPerson: true }, req });
    const avatars = await userAvatarUrls({ req, user, timeZone: "UTC", admin: this.payload.config.routes.admin, now: new Date() }, [account as never]);
    const userId = Number(user.id);
    return { userId, name: String(account.name ?? "Someone"), color: collaboratorColor(userId), avatar: avatars.get(userId) ?? null, role };
  }

  /** One room per document per process, loaded once. */
  private room(row: CollabDocumentRow): Promise<Room> {
    const existing = this.rooms.get(row.id);
    if (existing && !existing.closed) return Promise.resolve(existing);
    const loading = this.loading.get(row.id);
    if (loading) return loading;
    const promise = (async () => {
      const db = await collabDb(this.payload);
      const stored = await readDocument(db, row.id);
      if (!stored) throw new Error("The shared draft is gone.");
      const { doc, seq } = buildDoc(stored.row, stored.updates);
      const room = new Room({
        row: stored.row, doc, seq, nodeTypes: this.nodeTypes ?? new Set(),
        store: storeFor(db, async (storyId) => checkpointStory(await createLocalReq({}, this.payload), storyId, { key: row.key })),
        onEmpty: (empty) => void this.unload(empty),
        log: (message, detail) => this.log(message, detail)
      });
      this.rooms.set(row.id, room);
      return room;
    })().finally(() => this.loading.delete(row.id));
    this.loading.set(row.id, promise);
    return promise;
  }

  private async unload(room: Room) {
    if (room.connections.size) return;
    await room.shutdown();
    if (this.rooms.get(room.row.id) === room) this.rooms.delete(room.row.id);
    room.doc.destroy();
  }

  private drop(client: Client) {
    this.clients.delete(client);
    client.room?.leave(client);
  }

  /** Sessions can be revoked and assignments change: check every connection again. */
  private async recheckAll() {
    await Promise.all([...this.clients].map((client) => this.recheck(client)));
  }

  private async recheck(client: Client) {
    if (client.ws.readyState !== WebSocket.OPEN) return;
    try {
      const authed = await this.authenticate(client.headers);
      if (!authed || Number(authed.user.id) !== client.identity.userId) return client.ws.close(CLOSE.unauthenticated, "Sign in again to keep writing.");
      const role = await collabRoleFor(authed.req, client.storyId, client.key);
      if (!role) return client.ws.close(CLOSE.forbidden, "You no longer have access to this story.");
      // An editor who became a staff writer keeps writing, without editor-only fields and blocks.
      client.editor = atLeast(authed.user, "editor");
      // A different role reconnects (this code is retried), joining with the new one.
      if (role !== client.role) client.ws.close(ROLE_CHANGED, "Your access to this story changed.");
    } catch (error) {
      this.log("Access recheck failed", { story: client.storyId, error: String(error) });
    }
  }

  private heartbeat() {
    for (const client of this.clients) {
      if (!client.alive) {
        client.ws.terminate();
        continue;
      }
      client.alive = false;
      client.ws.ping();
    }
  }

  /** Store and checkpoint everything, then close sockets with a retryable code. */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    for (const timer of this.timers) clearInterval(timer);
    // Stop taking connections, but don't wait yet: open sockets keep the HTTP server from closing until they end.
    const closed = new Promise<void>((resolve) => this.http.close(() => resolve()));
    await Promise.allSettled([...this.loading.values()]);
    await Promise.allSettled([...this.rooms.values()].map((room) => room.shutdown()));
    // Browsers that got the close message hang up themselves; anything left after a moment is cut off.
    const deadline = Date.now() + 1000;
    while (this.wss.clients.size && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    for (const ws of this.wss.clients) ws.terminate();
    await closed;
    this.rooms.clear();
    if (this.listener) {
      await this.listener.query(`UNLISTEN ${COLLAB_CHANNEL}`).catch(() => undefined);
      this.listener.release();
      this.listener = null;
    }
  }

  /** Loaded rooms (tests and diagnostics). */
  loadedRoom(documentId: number): Room | undefined {
    return this.rooms.get(documentId);
  }
}
