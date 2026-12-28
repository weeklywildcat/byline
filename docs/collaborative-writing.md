# Collaborative writing

Status: **Phase 1 (server, storage, editor binding and the Story screen controls) is built; browser tests are still to come.** Everything is behind `BYLINE_COLLABORATION` (default `off`), so merging changes nothing until an operator turns it on. Do not turn it on in production yet. Architecture decisions and evidence: [ADR 0001](adr/0001-collaborative-editing.md).

## How it works

- A Story with a shared document has one authoritative draft in PostgreSQL (`byline_collab_documents`, `byline_collab_updates`). Every change is stored **before** it is acknowledged; the browser shows "Saved" only after that acknowledgement.
- The collaboration process (`npm run collab -w @byline/newsroom`) serves `/api/byline/collab/<story id>` over WebSocket beside the newsroom. It authenticates from the newsroom session cookie, checks the `Origin`, and decides the role from story context (`src/collab/access.ts`), never from the client. Access is re-checked every 30 seconds.
- Payload stays the owner of drafts, versions and publication. The shared document is **materialized** into a Payload draft version (a checkpoint) after a pause in writing, on shutdown, and before anything that must act on an exact revision (submit for review, restore a version, turning collaboration off). That is the revision fence (`checkpointStory`).
- While a Story is shared, its body and shared fields change only through the shared document. A person's form save keeps the shared content; an integration (MCP) that tries to change content gets a 409.
- Payload's "someone else is editing" lock is hidden for shared Stories.

## The Story screen

- The header's save line shows the shared draft's state: **Saved** (stored on the server), **Saving…**, **Connecting…**, **Offline** (changes are kept in the tab and sent on reconnect), or why the session ended with a **Reload** button.
- One menu beside it shows who is here (with their cursor colour), your mode (**Writing** or **Viewing**), and, for a pilot Story, **Stop writing together**. A pilot Story that isn't shared offers **Write together** in the More menu.
- Publish and Submit for review wait until this browser's changes are stored.
- Leaving the page with changes not yet stored asks first.
- Yjs and y-websocket load only for a shared Story. `lib0` reads `localStorage` as it loads, which throws where the browser blocks storage (school Chromebooks), so it must never be in the bundle every admin page loads.

## Running it locally

`scripts/seed-collab-browser.ts` creates a throwaway newsroom (accounts `maya@`, `jordan@` and `sam@example.test`, password `collab-fixture-password`, and one Story). Run `next dev` and `npm run collab` with the same environment plus `BYLINE_COLLABORATION=on`, `BYLINE_COLLAB_PORT` and `BYLINE_COLLAB_URL=ws://localhost:<port>/api/byline/collab` (Next's dev server doesn't proxy WebSockets).

## Rollout

`BYLINE_COLLABORATION=off|pilot|on`. `pilot` shares only Stories whose plan has collaboration turned on. Other settings: `BYLINE_COLLAB_PORT` (3012), `BYLINE_COLLAB_URL` (same-origin `/api/byline/collab`), `BYLINE_COLLAB_ALLOWED_ORIGINS`. The reverse proxy must route `/api/byline/collab` to the collaboration process with WebSocket upgrade enabled (the production compose file and proxy live outside this repository).

## Rollback

1. Set `BYLINE_COLLABORATION=off` and restart the newsroom and the collaboration process, so no Story can be shared again behind the next step.
2. Save and close every shared draft:

   ```bash
   npm run collab:admin -w @byline/newsroom -- retire-all
   ```

3. Check that none are left (`status` prints `0 active shared draft(s)`), and only then revert the migration if you need to. Its `down` refuses while a shared draft is open.

`retire-all` saves every shared draft into a Payload draft version before retiring it, so nothing that was synchronized is lost.

## Install-time patch

Payload's Lexical block and link nodes cannot be constructed without arguments, which `@lexical/yjs` requires. `scripts/patch-payload-lexical.mjs` (run by `postinstall` and in the newsroom Dockerfile) makes their constructor argument optional and fails loudly if Payload's files change shape.

## Not done yet

Browser tests, accessibility review, Phases 2–5 (revision comparison and named checkpoints, suggesting mode, alternative drafts and merging, hardening).
