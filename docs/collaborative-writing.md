# Collaborative writing

Several people can write in one Story at the same time, suggest changes instead of making them, comment on exact words, keep named versions, compare any two, and work on an alternative draft that is merged back later.

Status: on by default. Editors choose who writes together on the Review workflows screen; `BYLINE_COLLABORATION`, when set, overrides them. Stories are only shared once the collaboration process and its proxy route are running ([rollout](#rollout)). Why it is built this way: [ADR 0001](adr/0001-collaborative-editing.md). What was asked for: [the brief](collaborative-writing-brief.md).

## How it works

- A shared Story has one authoritative draft in PostgreSQL (`byline_collab_documents`, `byline_collab_updates`). Every change is stored **before** it is acknowledged, and the browser says "Saved" only after that.
- The collaboration process (`npm run collab -w @byline/newsroom`) serves `/api/byline/collab/<story id>` over WebSocket beside the newsroom. It signs people in from the newsroom session cookie, checks `Origin`, and decides what each may do from story context (`src/collab/access.ts`), never from what the browser says. It checks again every 30 seconds.
- Payload still owns drafts, versions, review and publishing. The shared draft is saved into a normal Payload draft version (a checkpoint) after a pause in writing, on shutdown, and before anything that needs an exact revision: submit, publish, schedule, restore, or turning sharing off. That is the revision fence (`checkpointStory`).
- While a Story is shared its article changes only through the shared draft. Saving the Story form keeps the shared words; an integration that writes article fields straight to the collection gets a 409. Payload's "someone else is editing" lock is hidden.
- Suggestions, changesets, version names and alternative drafts are rows beside the Story (`src/writing/db.ts`). None is ever part of the article, a version, or a public snapshot.

A **passage** is one top-level piece of the article: a paragraph, heading, quote, list or block. In a shared draft its id stays the same as it is edited or moved.

## The Story screen

- The save line says **Saved** (stored on the server), **Saving…**, **Connecting…**, **Offline** (changes stay in this tab and are sent on reconnect), or why the session ended, with **Reload**.
- One menu shows who is here, your mode, and, for a pilot Story, **Stop writing together**. Choose a person to follow where they are; scrolling, typing or a key press stops it. A pilot Story that isn't shared offers **Write together** in More story actions.
- The panel beside the article has Suggestions, Comments and Drafts. It sits beside the article where there is room (960px measured on the writing area) and is a Sheet otherwise. The address keeps it: `?view=write&panel=comments`.
- Submit and Publish wait until your changes are stored. If suggestions are open, Publish and Schedule say that only the accepted draft goes out.
- Unsaved words are never kept in the browser's storage. Leaving with changes not yet stored asks first.

## Modes

| Mode | What typing does | Who |
| --- | --- | --- |
| Writing | Changes the draft for everyone | People who may edit the Story |
| Suggesting | Proposes a change beside the draft | Also people with a task on an unpublished Story |
| Viewing | Nothing. Shows the draft live with suggestions in place | Everyone who can open it |

The server enforces this: only a writer's connection may change the draft, and only a writer may accept. Suggesting and Viewing work on a private copy that keeps up with the draft, so colleagues' cursors are drawn only in Writing. Following works in every mode.

## Suggesting

Each suggestion keeps the passage it changes, what that passage said, and what it should say. The browser saves them as you type; the server compares with the draft itself and never trusts the browser's idea of the original.

- Added words are tinted and underlined, removed words struck through, so neither relies on colour.
- Words, formatting, links, headings, lists and whole paragraphs can be suggested. Photos, embeds and other blocks can't yet, and neither can the headline or other fields: leave a comment, or switch to Writing.
- **Explain** adds a reason. **Discuss** starts a comment thread about it.
- A changeset is a set of suggestions with one purpose, reviewed together. Connected apps make these.

### Accepting

Accepting places the change on the draft **as it is now**, in one transaction with recording it. Edits elsewhere in the passage are kept. If the same words changed since, the suggestion is marked as no longer fitting and the draft is left alone; **Resolve…** shows the three versions side by side and lets a person choose or write one.

**Accept all…** and **Accept this set…** first show what would go in and what would not. If the draft changes before you confirm, nothing happens and you are asked to look again. Deciding twice on the same suggestion does nothing. Accepting never publishes.

## Comments

Select words and choose **Comment**. The comment keeps those words and follows them as the text around them changes; when they are gone it says so instead of pointing somewhere else. Threads have replies, mentions (through the usual [notifications](notifications.md), only for people who can open the Story) and Resolve. They are Story notes, so they stay private after publication.

## Versions

History lists saved versions with who wrote in each, what changed since the one before, and names. **Name the draft as it is now…** keeps the draft as it is now under a name. Ordinary versions beyond the newest 200 are pruned; versions that were named, sent for review, published, or that an alternative draft started from are always kept (`src/writing/checkpoints.ts`).

### Comparing

Compare any two versions, the draft and the published copy, or an alternative. The comparison is by passage and then by word, and says what changed about a block. History, suggestions, merging and connected apps all use this one engine (`packages/editor/src/passages`).

**Restore** puts back a whole version (the draft before it is saved first). **Put back in the draft** restores one passage or field and leaves the rest of the draft alone.

## Alternatives

An alternative draft is a second version of the Story, for a different opening or a risky rewrite. It is written in the same editor, by several people if they like, and the Story's own draft doesn't change. While one is open the screen says so, and Submit and Publish are off. Someone who may only suggest can start one and propose it.

### Merging

**Merge…** compares three versions: where the alternative started, the draft now, and the alternative. Changes to different words combine by themselves. Where both changed the same words a person chooses the draft's, the alternative's, both, or writes one; nothing is saved until every clash is settled. If either draft changes after the preview, you look again. The draft before merging is kept as a named version. The slug and publication date never come from an alternative.

## Connected apps

[MCP](mcp.md#passages-and-suggestions) clients work on the accepted draft with passage ids. An edit quotes what the passage says now and is refused if it says anything else. Refusals carry a code the app can act on:

| `conflict.code` | Meaning |
| --- | --- |
| `stale_revision` | The draft changed; `revision` is the new one |
| `original_changed` | The passage doesn't say what was quoted; `current` is what it says |
| `missing_passage` | No such passage |
| `block` | A photo, embed or other block; these tools change words |
| `overlapping_edits` | Two edits in one request change the same words |
| `not_shared` | Suggestions need the Story to be written together |

### Changing the draft from the server

Server code never writes article fields of a shared Story with `payload.update`. Use `changeDraft` (`src/writing/draft.ts`): it works for shared and unshared Stories, runs under the Story's row lock, and saves a version. Read with `readDraft`.

## Security

- **Access**: every endpoint, socket and app tool goes through story context. A participant never sees the unpublished rewrite of a published Story. Losing access closes the socket within 30 seconds; losing the editor role takes editor-only fields and blocks away on the open connection.
- **Input**: updates are limited in size and rate and may hold only known node types. An invalid document is never saved into Payload. Suggested content is checked against a list of allowed fields, links and formatting.
- **Identity**: names and colours on cursors, and authors of versions and suggestions, come from the account, never from the browser. Work done through an app says so.
- **Privacy**: nothing here is in a public projection. The activity log records that a suggestion was accepted, not its words. App receipts hold ids, never text.

## Running it

```bash
export DATABASE_URL=postgres://localhost:5432/byline_newsroom_test_collab_browser
export PAYLOAD_SECRET=collab-browser-fixture-secret-0123456789 BYLINE_DB_PUSH=0
export BYLINE_COLLABORATION=on BYLINE_COLLAB_PORT=3029
export BYLINE_COLLAB_URL=ws://localhost:3029/api/byline/collab
cd apps/newsroom && node --import tsx scripts/seed-collab-browser.ts
```

The script resets that throwaway database and says how to sign in. Then run `npm run dev` and `npm run collab` with the same environment. `BYLINE_COLLAB_URL` is only needed because Next's dev server doesn't proxy WebSockets.

## Checking it

| Check | Command (in `apps/newsroom` unless noted) |
| --- | --- |
| Comparison, merging, suggesting (with random edits) | `npm run test:editor` (repository root) |
| Panels, saving suggestions, addresses | `npm test` |
| Server, storage, permissions, app tools | `npm run test:integration -- tests/integration/collab.test.ts tests/integration/writing.test.ts tests/integration/mcp.test.ts` |
| Several real browsers: Chromium, WebKit, touch | `npm run test:collab:browser` |

`BYLINE_COLLAB_BROWSERS=chromium` runs one browser. `BYLINE_COLLAB_SHOTS=<folder>` saves screenshots.

## Rollout

| Setting | Default | |
| --- | --- | --- |
| `BYLINE_COLLABORATION` | unset | Unset: editors choose under Review workflows → Writing together (default Every story). `off`, `pilot` or `on` fixes it and locks the setting |
| `BYLINE_COLLAB_PORT` | `3012` | Where the collaboration process listens |
| `BYLINE_COLLAB_URL` | same origin | Public address, when it isn't `/api/byline/collab` on the newsroom's own |
| `BYLINE_COLLAB_ALLOWED_ORIGINS` | the newsroom | Extra origins allowed to connect |

1. Back up the database and run the migration (`20261228_041709_collaborative_writing`). It only adds tables and columns.
2. Run one collaboration process from the newsroom image with `npm run collab`, the newsroom's environment, and a restart policy. `GET /healthz` answers `ok`, or 503 while it is stopping. Give it at least 30 seconds to stop: it saves open drafts first.
3. Route `/api/byline/collab` to it in the reverse proxy, with WebSocket upgrades, cookies and `Origin` passed through, and an idle timeout over a minute.
4. Editors choose Every story, Only stories you choose, or Off on the Review workflows screen. Until a browser can reach the process (`/api/byline/collab/healthz`), Stories keep Payload's lock and autosave.
5. Open an unpublished Story. With two people: type at once, go offline and return, suggest and accept, submit, and check the saved version in History.


Run one process. A second is safe (they tell each other about changes through PostgreSQL) but isn't needed for one newsroom.

## Recovery

| What happened | What to do |
| --- | --- |
| The collaboration process stopped | Restart it. Browsers reconnect and send what they hold. Nothing that said "Saved" is lost. |
| It lost the database | It reconnects by itself and catches up. Browsers say "Saving…" meanwhile. |
| Drafts stay on "Connecting…" | Check `/healthz`, then the proxy's WebSocket route, then that `Origin` is allowed. |
| A Story won't save into Payload | The log names the Story and the reason. Its changes are still stored. |
| One Story misbehaves | **Stop writing together** in its menu saves it and returns it to one writer at a time. |

`npm run collab:admin -w @byline/newsroom -- status` lists shared drafts and how many changes each has since its last saved version. Database backups include everything.

## Rollback

1. Set `BYLINE_COLLABORATION=off` and restart the newsroom and the collaboration process, so no Story can be shared again behind the next step.
2. Save and close every shared draft:

   ```bash
   npm run collab:admin -w @byline/newsroom -- retire-all
   ```

3. Check that `status` prints `0 active shared draft(s)`. The newsroom now works as it did before, and suggestions, names and alternatives are kept for later.
4. Revert the migration only if you need the tables gone: that deletes open suggestions, version names and alternatives. Its `down` refuses while a shared draft is open. `payload migrate:down` undoes the whole last batch, so check `migrate:status` first.

## Install-time patch

Payload's Lexical block and link nodes can't be constructed without arguments, which `@lexical/yjs` requires. `scripts/patch-payload-lexical.mjs` (run by `postinstall` and in the newsroom Dockerfile) makes the argument optional and fails loudly if Payload's files change shape.

Yjs and y-websocket load only for a shared Story: `lib0` reads `localStorage` as it loads, which throws where the browser blocks storage (school Chromebooks).
