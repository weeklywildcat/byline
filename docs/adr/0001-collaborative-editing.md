# ADR 0001: Collaborative writing, suggestions and revisions

- Status: accepted and implemented, off by default ([how it works now](../collaborative-writing.md))
- Date: 2026-12-08
- Scope: the Story writing surface in the newsroom (`apps/newsroom`), the
  article editor (`@byline/editor`), Story versions, review and the MCP tools

## Context

Reporters write in Google Docs and paste into Byline because Byline lets one
person edit a Story at a time (Payload's document lock) and has no way to
propose a change without making it. We want Byline to be where a story is
written, edited, reviewed and revised, with stronger accountability than a
document editor gives.

What must not change:

- Payload owns Stories, drafts, versions, access, validation and publication.
- Lexical (Payload's `richText` field, built by `@byline/editor`) is the editor.
  There is no second editor, workflow or version history.
- PostgreSQL is the only database. No Redis, Kubernetes or SaaS.
- `byline-v1` is unchanged. The public site keeps reading static snapshots.
- The newsroom UI stays shadcn/Base Nova from `@byline/newsroom-ui`.

## Evidence (Phase 0)

The prototype is `packages/editor/src/collab/` with
`packages/editor/tests/collab-compat.test.ts`, run against Byline's actual
Payload nodes (`ServerBlockNode`, `ServerInlineBlockNode`, `LinkNode`,
`AutoLinkNode`, headings, quotes, lists) and the fixture story that uses every
article block.

Installed versions (one copy each, already in the lockfile through Payload):
`lexical` 0.50.0, `@lexical/yjs` 0.50.0, `yjs` 13.6.33, `lib0` 0.2.119.

| Question | Finding |
| --- | --- |
| Can `@lexical/yjs` sync Payload's nodes? | Not unmodified. It constructs every registered node with `new klass()` (to learn its properties, and for every node a collaborator inserts). Payload 3.92.1's Block, Inline Block and Link constructors destructure their argument, so they throw. Lexical's dev-mode check (`errorOnTypeKlassMismatch`) requires one exact class per node type, so a subclass, proxy or bound class cannot stand in for Payload's. See [Payload nodes](#payload-nodes). |
| Do custom blocks survive? | Yes. The fixture story (photos, galleries, quotes, footnotes, sources, data tables, timelines, every block) seeds a shared document, syncs to a second editor, survives encoding/decoding as a server restart would, and normalizes to exactly the same `byline-v1` body. |
| Concurrent editing | Different paragraphs, the same paragraph (character-level), three writers at once, formatting and Unicode (combining marks, emoji ZWJ sequences, CJK) all converge. |
| Block fields | Payload keeps all of a block's fields in one `__fields` object; synced as one attribute, the last whole object wins. With per-field sync ([below](#block-fields)) a caption edit and a placement change made at the same time both survive. |
| Remote insertion | A block inserted by a collaborator arrives with all of its fields in one commit (no half-rendered block). |
| Undo | Yjs `UndoManager` (from `createUndoManager`) undoes only this person's changes, including block field edits, and leaves a collaborator's edit to the same block. |
| Initialization | Seeding refuses a document that already has content. The server seeds; clients never bootstrap (Lexical's guidance: two clients bootstrapping at once duplicate the document). |
| Batched updates | A local update that commits in the same Lexical batch as a pending remote update inherits the `collaboration` tag and is never sent to Yjs. In a browser remote updates commit on a microtask before the next input event, so typing cannot hit this; Byline code must never start a local edit synchronously from a remote-change listener. |

## Decisions

### Provider and transport

- **Yjs 13 with `@lexical/yjs` V1 bindings.** Lexical documents y-websocket as
  "the only officially supported Yjs connection provider". `@lexical/y` (Yjs
  14) and the V2 binding are experimental and are not adopted.
- **Client: `y-websocket`'s `WebsocketProvider`** (Lexical's documented
  provider) with cross-tab BroadcastChannel off and no IndexedDB persistence.
- **Server: Byline's own y-protocols server** on `ws`, in the newsroom codebase,
  as a separate process from the same image (`npm run collab`). Hocuspocus 4 was
  considered: it is well built, but its provider is not the one Lexical
  documents, its persistence model is debounced document stores, and Byline
  needs per-update decisions it would have to override anyway (roles that may
  not write, structural validation, acknowledgement after a durable write,
  identity-bound awareness, per-connection rate limits). The y-protocols sync
  and awareness wire format is kept exactly, so the documented provider works
  unchanged; Byline adds one message type (persisted acknowledgement).
- **Same origin.** The reverse proxy routes `/api/byline/collab` (WebSocket
  upgrade) to the collaboration process. The session cookie authenticates the
  upgrade; the `Origin` header must be the newsroom's.

### Payload nodes

`scripts/patch-payload-lexical.mjs` (root `postinstall`, and explicitly in the
newsroom image) gives the three constructors a default argument (`= {}`), the
smallest change that makes them constructible. It checks the Payload version
and the exact number of constructors and fails the install if either changes,
so an upgrade cannot quietly ship an editor that breaks under collaboration.
`collab-compat.test.ts` also fails if the patch is missing. Remove it when
Payload ships default constructor arguments (to be proposed upstream).

### Block fields

`__fields` and `__cacheBuster` are excluded from attribute sync. A node
transform mirrors each top-level field into the node's Lexical NodeState
(`bf:<field>`), which `@lexical/yjs` syncs key by key; after a remote change the
fields are rebuilt from that state in the same tick. The state is stripped
(`withoutSyncState`) whenever Lexical JSON is exported for storage, so stored
bodies are unchanged. Links keep whole-object sync (a link is atomic).

### Documents, persistence and saved state

- One Yjs document per Story working copy (`main`) and per alternative draft.
  Layout: `body` (XmlText root of the Lexical binding) and `fields` (a Y.Map of
  the other writable Story fields; headline, deck, kicker, captions and notes
  are Y.Text so simultaneous typing merges).
- PostgreSQL tables outside Payload collections (like presence and polls):
  `byline_collab_documents` (one row per document: story, key, generation id,
  schema version, state, compacted snapshot) and `byline_collab_updates`
  (append-only updates with actor and attribution). Compaction folds updates
  into the snapshot in one transaction.
- **Persist, then acknowledge.** Each update is written before it is applied
  and broadcast. The server then sends the document's state vector; the client
  shows **Saved** only when the server's clock for its own client id covers
  everything it has written. Syncing (sent, not yet stored), offline (kept in
  memory, not stored) and saved are distinct states. A client that reconnects
  resends anything unacknowledged through the normal sync handshake.
- **Initialization happens once,** on the server, inside a transaction holding
  the Story's advisory lock: the row insert is the claim, so two people opening
  a story together get one seeded document.
- **Generations.** Turning collaboration off (after materializing) or
  restoring a version retires the document; the next session starts a new
  generation from the Payload draft. Clients carry the generation and are
  refused if it is stale.
- Graceful shutdown stops accepting connections, drains each room's write
  queue, materializes dirty documents and closes sockets with a
  reconnect-later code.

### One writer

While a Story has an active collaborative document:

- the collaboration server is the only writer of the Story's content fields.
  It **materializes** the shared document into a Payload draft (`autosave`
  semantics, so a working session refreshes one autosave version rather than
  creating one per keystroke) after a pause in typing and before any fence;
- the browser never autosaves that Story (the form mirrors the shared document
  without being marked modified), and the server refuses content writes to it
  from REST, GraphQL, MCP or the Local API without the collaboration context;
- Payload's document lock is hidden for that Story only (read access on
  `payload-locked-documents`), because the room enforces who may write. Every
  other document keeps ordinary locking.

### Revision fence

Submission, publication, scheduling, restore and any server-side edit take the
Story's advisory lock, ask the room to flush, materialize the exact current
state into a version, and then act on **that version id**. A review is still of
one immutable version; approval fingerprints and staleness rules are untouched.

### Permissions

The room's role is decided by the server from story context on connect and
rechecked every 30 seconds and on every reconnect: `write` (Story managers),
`suggest`, `view`. Only `write` connections may send document updates; others
are closed if they try. Awareness identity is rewritten by the server from the
authenticated account. Updates are size-limited, rate-limited and structurally
validated (known top-level types, known node types, no sub-documents or binary
content); a full semantic validation (`normalizePayloadArticleBody`) runs on
every materialization, and an invalid document is never materialized.

### Suggestions

Suggestions are a structured model beside a clean accepted document, never
marks inside it. A Suggesting session edits an isolated fork of the accepted
document (same Lexical nodes, renderer and tools) that is never connected to
the write channel. Its differences from the accepted document are grouped into
hunks per stable block and stored as suggestions with Yjs relative-position
anchors, the original text as a precondition and the base revision. Acceptance
is a server operation under the revision fence that re-resolves the anchors,
checks the precondition and applies the change to the accepted document in the
same transaction that records the decision. Rejection never touches the
document.

### Revisions and merging

Payload versions remain the history. Byline records collaborators per version,
names checkpoints and pins versions that must outlive the retention limit
(named, submitted, published and alternative bases), replacing Payload's
`maxPerDoc` deletion with a pruning job that skips pins. Comparison is one
engine (`domain/review-diff.ts` grown into block- and word-level diffs keyed by
stable block ids) used by History, Review and Suggestions. Three-way merges run
over semantic units (blocks by id, text runs, fields), never serialized JSON;
overlaps are explicit conflicts resolved in a visual resolver.

## What changed while building it

- **Passages instead of block ids.** Byline text has no stored ids, so a passage is identified by its Yjs item in the shared document, and outside one by its place and a digest of what it says. Suggestions store passage ids plus the original passage, not relative positions: the original is enough to place a change among later edits, and it survives the shared document being replaced.
- **Suggesting works on a private copy** that is kept up to date with the accepted draft; what differs is what is suggested. Viewing uses the same copy without typing, which is how suggestions appear in place.
- **One engine** (`packages/editor/src/passages`) compares, places and merges. Review arranges its results around what a reviewer looks at (`domain/review-diff.ts`), using the same matching and word comparison.
- **Alternatives are shared documents too**, under their own key, so they are written with the same editor, server and permissions as the draft.

## Consequences

- One more process (the collaboration server) and one proxy route in production.
- A small install-time patch to Payload until upstream accepts it.
- Stories with collaboration enabled save through the collaboration server;
  stories without it behave exactly as before (lock, autosave, publish).
