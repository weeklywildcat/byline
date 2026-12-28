# Collaborative writing: the brief

The full requirements the work in [collaborative writing](collaborative-writing.md) is built against, as given on December 8, 2026. What is decided and why is in [ADR 0001](adr/0001-collaborative-editing.md).

Implement a complete collaborative editorial experience in `weeklywildcat/byline`, combining the best aspects of Google Docs' collaboration model and GitHub's revision and review workflows.
The goal is to make Byline the primary place where reporters write, collaborate, edit, review and revise articles, without needing Google Docs or duplicate Story records.
Implement working functionality, not just a design document. Work in independently testable slices, open pull requests, and document the architectural decisions.

## 1. Understand the existing architecture

Before implementation, read the repository's `AGENTS.md` files and inspect:

* `packages/editor/`
* `packages/article-body/`
* `packages/newsroom-ui/`
* `apps/newsroom/src/ui/story/`
* `apps/newsroom/src/collections/Stories.ts`
* `apps/newsroom/src/newsroom/story-history.ts`
* `apps/newsroom/src/newsroom/story-activity.ts`
* `apps/newsroom/src/newsroom/presence.ts`
* `apps/newsroom/src/access/story-context.ts`
* `apps/newsroom/src/mcp/`
* The existing review engine and word-level comparison implementation.
* Any current implementation of merging duplicate Stories.

Read `docs/article-editor.md`, `docs/review.md`, and `docs/newsroom-activity.md`.
Preserve the existing architectural boundaries:

* Payload continues to own Stories, drafts, versions, access control, validation and publication.
* Lexical remains the editor.
* PostgreSQL remains the database.
* Byline's semantic article-body contract remains unchanged unless a genuinely necessary extension is identified.
* The public Astro website continues consuming static snapshots.
* The existing Shadcn/Base Nova design system remains the source of all newsroom interface components.

Do not create a second story editor, parallel editorial workflow, or separate version history system.

## 2. Technology and architectural research

Use these primary references:

* Lexical collaboration: https://lexical.dev/docs/collaboration/react
* Yjs: https://docs.yjs.dev/
* Yjs document updates: https://docs.yjs.dev/api/document-updates
* Yjs relative positions: https://docs.yjs.dev/api/relative-positions
* Hocuspocus: https://tiptap.dev/docs/hocuspocus/introduction
* Payload custom editor features: https://payloadcms.com/docs/rich-text/custom-features
* Git three-way merging: https://git-scm.com/docs/git-merge-file
* node-diff3: https://github.com/bhousel/node-diff3
* jsdiff: https://github.com/kpdecker/jsdiff
* Tracked changes interaction reference: https://tiptap.dev/docs/tracked-changes/getting-started/overview

Prefer the established Lexical/Yjs integration compatible with Byline's installed Payload and Lexical versions.
Evaluate `@lexical/yjs`, Yjs 13, Hocuspocus, and `y-websocket`. Lexical's documented provider compatibility must be verified before selecting a production transport.
Do not adopt experimental Yjs 14 APIs solely because they are newer. Avoid multiple incompatible instances of Lexical or Yjs.
Build a small compatibility prototype using Byline's actual Payload Lexical editor, including custom article blocks. Prove synchronization, serialization, undo, initialization and persistence before building the production interface.
Record the findings in an ADR.

## 3. Collaborative writing infrastructure

Implement a self-hosted collaboration service.
Use Yjs for the synchronized working document, WebSockets for real-time communication, and PostgreSQL for durable persistence.
The service should run alongside the existing newsroom deployment. Integrate it into the existing Docker and reverse-proxy setup.
Do not require Redis, Kubernetes, external SaaS subscriptions or additional database infrastructure for the current single-server deployment.
Implement:

* Authenticated story-specific collaboration sessions.
* Server-authorized read and write permissions.
* Incremental document synchronization.
* Automatic reconnection.
* Durable document updates and periodic compaction.
* Graceful shutdown without losing acknowledged edits.
* Stable story and document-generation identifiers.
* Safe initialization from existing Payload drafts.
* Schema compatibility checks between clients and server.
* Resource limits, rate limits and room isolation.

Only mark changes as saved once the server has durably persisted them. Distinguish syncing from persisted state.
Ensure initialization happens exactly once. Two users opening an existing article simultaneously must not duplicate its content.
Use a single authoritative write path while collaboration is active. Independent Payload autosaves, API requests and collaboration updates must never overwrite each other.
The collaboration state represents the live working copy. Native Payload versions represent durable editorial checkpoints. Materialize synchronized, validated Lexical JSON through Payload's existing draft infrastructure.
Use proper revision fencing and database transactions when creating checkpoints.
Do not store every individual keystroke as a Payload version.

## 4. Editor modes

Add three modes to the existing Story writing interface:

### Writing

The default mode for authorized writers.

* Changes immediately affect the shared working draft.
* Other collaborators see edits in real time.
* Writers can type, format text, rearrange blocks and use supported article tools.
* Undo and redo affect the user's own changes without reverting unrelated collaborator changes.

### Suggesting

A non-destructive editing mode.
Users should be able to type naturally in the existing article canvas. Their insertions, deletions and replacements appear as proposed changes rather than immediately modifying accepted copy.
Support:

* Text insertion and deletion.
* Replacement of passages.
* Formatting changes.
* Paragraph and heading changes.
* Pasting and selecting text.
* Suggestions spanning multiple paragraphs.
* Editing or withdrawing one's own pending suggestions.
* Explanation and discussion attached to suggestions.

Implement changes to complex article blocks only when they can be represented and resolved safely. Disable unsupported suggestion operations with a clear explanation rather than silently modifying accepted content.

### Viewing

A read-only mode that presents the accepted draft cleanly.
Allow users to inspect pending comments and suggestions where their permissions permit.
Modes are interface preferences, not security boundaries. Enforce actual permissions on the server.
A user granted suggestion-only access must not be able to apply direct Yjs updates to the accepted document.

## 5. Suggestion architecture

Treat suggestions as structured, durable editorial change proposals with an immutable base revision.
Do not simply insert proposed text into the canonical article body and depend on stripping annotations during publication.
Maintain a clean accepted document and a separate suggestion model. Render suggestions as a projection over the accepted document in the same visual article surface.
If necessary, use an isolated proposal editing projection with the same Lexical nodes, renderer and toolbars. Never broadcast unaccepted changes through the accepted-document write channel.
Prototype the suggestion editing mechanism before committing to a particular Lexical plugin architecture.
Each suggestion or grouped change should include:

* Stable identifier.
* Story identifier.
* Author and existing integration attribution.
* Creation and modification times.
* Base revision.
* Stable block identifiers and text anchors.
* Original and proposed content.
* Change type.
* Status: pending, accepted, rejected, withdrawn or conflicted.
* Decision attribution and timestamps.
* Associated discussion, where appropriate.

Use Yjs-relative positions where appropriate, backed by stable block identifiers and original-content preconditions.
Do not rely on absolute character offsets or temporary Lexical node keys across sessions.
Handle anchors that become ambiguous, are deleted, or change meaning. Never apply a suggestion to a different matching passage merely because the text looks similar.
Group consecutive typing into sensible suggestion hunks. Do not create dozens of suggestions for a single sentence.
Support:

* Accept or reject individually.
* Accept or reject a related change set.
* Previous and next suggestion.
* Filtering by author, status and change type.
* Bulk acceptance or rejection with a reviewable preview.
* Editing one's own pending proposal.
* Discussion and mentions using existing newsroom notification infrastructure.

Acceptance must be an authorized, server-controlled, idempotent operation that validates the latest revision and applies the change to the accepted document.
Make the document update and suggestion decision atomic or provide a durable, recoverable mechanism with equivalent guarantees.
Rejected suggestions must never modify accepted copy.

## 6. Git-style revision model

Implement Git-inspired editorial semantics without actually storing articles in Git repositories.
Use Payload versions as the existing revision history, extending them where necessary to record revision relationships and collaborators.
Introduce changesets: logical groups of proposed edits that share a base revision and can be reviewed together.
A changeset can be considered the editorial equivalent of a lightweight pull request.
Support:

* Named revision checkpoints.
* Comparison between any two retained revisions.
* Comparison against the currently published version.
* Word-level and block-level differences.
* Changed media, captions and formatting.
* Author and co-contributor attribution.
* Restoring a complete revision.
* Restoring an individual passage or block through a new revision.
* Reviewing a changeset before applying it.

Meaningful named checkpoints, submitted review versions and alternative-draft bases must not disappear silently when Payload's ordinary autosave retention limit is reached. Design compatible retention or protected snapshots without introducing an unnecessary second versioning system.
Build on Byline's existing review comparison functionality. Consolidate comparison logic rather than implementing competing diff engines for History, Review and Suggestions.

## 7. Three-way merging and conflicts

Use a three-way merge model:

* Base: the original revision.
* Current: the latest accepted working draft.
* Proposed: the suggested or alternative revision.

Evaluate `node-diff3` for token-level three-way merging and reuse the existing word-level diff implementation where feasible.
Use structured merge regions rather than literal Git conflict markers.
Automatically identify non-overlapping changes.
For overlapping changes, ambiguous anchors or destructive edits involving moved and deleted blocks, require an explicit editorial decision.
A CRDT can reconcile concurrent operations mechanically, but it cannot determine which of two different factual claims is correct. Do not confuse synchronization with editorial correctness.
Never run a blind line-based merge over serialized Lexical JSON.
Merge at appropriate semantic boundaries:

* Stable article block IDs.
* Paragraphs and text runs.
* Formatting and links.
* Structured block fields.
* Media relationships.
* Lists and ordering.

Preserve whitespace, punctuation, Unicode, formatting and media references.
Provide a visual conflict resolver with:

* Original passage.
* Current passage.
* Proposed passage.
* Keep current.
* Use proposed.
* Write a combined passage.

Show the resulting passage before applying it. If the document changes during conflict resolution, revalidate the decision against the latest revision.
Do not silently select a winner.

## 8. Alternative drafts

Allow staff to create alternative drafts inside an existing Story rather than creating duplicate Stories.
An alternative draft is an intentionally separate working copy derived from a known revision.
Examples:

* An alternative opening.
* A different approach to a feature.
* A substantially rewritten draft.
* An independent editor's revision.

Support:

* Creating and naming an alternative.
* Identifying its author and base revision.
* Opening it in the same Byline writing interface.
* Comparing it against the main draft.
* Submitting it as a proposed changeset.
* Merging non-conflicting changes.
* Resolving conflicts.
* Archiving or discarding the alternative without destroying main history.

Do not expose Git terminology such as branches, HEAD, rebasing or commits in the normal staff experience.
If duplicate-story merging already exists, reuse its comparison and conflict resolution primitives. Keep duplicate-story consolidation separate from merging revisions of the same Story.

## 9. Interface design

The visual experience must feel like Byline, not a standalone text editor or a visually copied Google Docs interface.
Keep the existing reader-facing article canvas, typography, width, spacing, article tools and Story workspace.
Use the current `@byline/newsroom-ui` Shadcn/Base Nova primitives.
Do not introduce a second global sidebar, alternative theme, persistent ribbon toolbar or unnecessary panels.

### Story header

Add a compact collaboration cluster containing:

* Overlapping collaborator avatars.
* A subtle live collaboration indicator.
* Saved/syncing/disconnected status.
* Writing/Suggesting/Viewing mode dropdown.
* Access to suggestions and revision history.

Reuse existing staff avatars and presence components.
Clicking a collaborator should reveal their current mode and optionally allow following their location in the article.

### Article canvas

Render collaborator selections and caret labels unobtrusively over the existing article surface.
Use distinct, accessible collaborator colors.
For suggestions:

* Additions use a soft colored highlight or underline.
* Deletions use strikethrough.
* Replacements display removed and proposed copy.
* Formatting proposals are clearly distinguishable.
* Selecting a suggestion opens its discussion and review controls.

The underlying article layout must remain readable even with numerous suggestions.

### Suggestion inspector

Use a contextual right-side panel on sufficiently wide screens.
On narrow screens and touch devices, use the existing responsive Sheet patterns.
Each suggestion card should contain:

* Author avatar and attribution.
* Time.
* Original and proposed text.
* Explanation or discussion.
* Accept and reject controls.
* Conflict status if relevant.

Use existing Shadcn cards, buttons, menus, popovers, tooltips, sheets, badges and accessible dialogs.
Support keyboard navigation and screen readers.
Do not move existing navigation breakpoints or replace the current Story workspace structure.

### History interface

Improve the existing History view with a clean, chronological timeline inspired by GitHub's commit history.
Group repetitive autosaves and collaborative editing sessions.
Display named revision checkpoints, contributor avatars, additions/removals summaries and review or publication milestones.
Selecting a revision opens a full article preview and comparison.
Provide inline and side-by-side comparison modes.
Use restrained colors, subtle borders and existing Byline design tokens.

## 10. Comments and discussion

Implement text-anchored discussion in the collaborative draft.
Use stable identifiers and relative positions. Comments should follow their target as surrounding text changes.
Support:

* Selecting text and commenting.
* Replies.
* Mentions.
* Resolving and reopening discussions.
* Orphaned or outdated anchor states.
* Linking discussion to a suggestion or changeset.

Do not duplicate notification or identity systems.
Preserve the existing distinction between draft discussions and formal review feedback attached to immutable submitted versions.

## 11. Review and publication integration

Preserve the existing submitted-version review model.
Reviewers must continue reviewing an exact, immutable revision even while writers collaborate on a newer draft.
Before submission, publishing, scheduling or restoration, establish a durable revision fence.
Ensure:

* The exact submitted revision contains the intended accepted copy.
* Pending suggestions cannot become published accidentally.
* Existing approval fingerprints and staleness rules remain authoritative.
* Only authorized editors can publish.
* Concurrent changes cannot silently alter the approved or published revision.
* Restoring an old revision creates a recoverable new revision rather than rewriting history.

If unresolved suggestions exist at publication time, show an appropriate warning and clearly state that only accepted content is being published.
Any change to approved copy must follow existing review rules.
Replace or adapt Payload's exclusive document locking only for stories participating in collaboration, and only after proving equivalent safeguards. Preserve ordinary locking behavior elsewhere.

## 12. Activity and contributor attribution

Integrate with Byline's existing newsroom activity system.
Show meaningful events such as:

* Edited an article collaboratively.
* Proposed changes.
* Accepted or rejected a changeset.
* Resolved a conflict.
* Created an alternative draft.
* Merged a revision.
* Restored a passage or version.

Avoid generating activity entries for every keystroke.
Extend existing version attribution to support multiple contributors to a collaborative checkpoint.
A person opening a document is not necessarily a contributor. Attribute revisions only to authenticated actors who actually changed content.
Preserve the existing person-plus-integration attribution for changes made through ChatGPT, Claude and other connected applications.
Never automatically change an article's public byline based on editing activity.

## 13. MCP and AI editing

Make every existing Story-content mutation collaboration-aware.
Introduce revision-aware tools for:

* Reading the current accepted draft and revision.
* Reading stable block identifiers.
* Comparing revisions.
* Creating suggested changesets.
* Listing pending suggestions.
* Applying authorized targeted edits.
* Reviewing and resolving suggested changes.

Consolidate with existing MCP tools and naming conventions.
Prefer targeted edits with original-text preconditions over full-document replacements.
A stale MCP request must never overwrite newer collaborative work.
If an agent proposes a change to a passage that has subsequently been modified, return a structured conflict or create an explicitly conflicted proposal.
Preserve registered-client attribution and idempotency.
Emit meaningful MCP events through the existing event infrastructure, not one event per synchronization update.

## 14. Security, privacy and reliability

Reuse Byline's existing story-context authorization.
Enforce permissions on every relevant API and collaboration operation, including reconnects and server-generated edits.
Requirements:

* Validate room access independently of client-supplied room names.
* Revoke active editing access when permissions or sessions are revoked.
* Never trust client-supplied author attribution.
* Authenticate and validate awareness identity.
* Reject malformed or oversized document updates.
* Protect privileged article blocks and confidential material.
* Validate resulting editor state against supported schemas.
* Prevent direct REST, GraphQL, MCP or raw Payload writes from bypassing collaboration authority.
* Keep suggestions, comments, collaboration records and private metadata out of public snapshots.
* Use appropriate WebSocket origin and session protections.
* Prevent cross-account data leakage on shared browsers.

Do not persist private drafts indefinitely in IndexedDB on school Chromebooks or shared newsroom devices by default.
Support temporary disconnections without losing in-memory pending changes. Clearly distinguish offline editing from successful server persistence.
Test existing Cloudflare and reverse-proxy deployment compatibility.

## 15. Verification

Use unit, integration, property-based and multi-browser Playwright tests where appropriate.
At minimum, prove:

* Two and three users can edit different passages simultaneously.
* Users can edit the same paragraph without losing independent changes.
* Opening the same existing draft simultaneously does not duplicate content.
* Collaborative undo does not revert another person's work.
* Formatting and Unicode survive synchronization.
* Photos, galleries, quotes, footnotes and other custom blocks survive round-trip serialization.
* Editing a custom block does not erase another collaborator's unrelated field changes.
* Receiving a remote block insertion does not steal local focus.
* Switching editor modes does not lose edits or selections.
* Suggesting does not mutate accepted or published copy.
* Accept and reject operations are correct and idempotent.
* Concurrent suggestion acceptance cannot apply a change twice.
* Deleted or ambiguous anchors surface conflicts.
* Clean three-way merges preserve both sides' independent changes.
* Overlapping changes require resolution.
* Stale MCP edits cannot replace newer content.
* Network interruptions reconnect safely.
* Server restarts preserve acknowledged edits.
* Publishing and review operate on exact synchronized revisions.
* Unauthorized users cannot access or modify drafts.
* Revoking permissions terminates access.
* Collaboration-disabled Stories retain existing functionality.

Test using multiple actual browser contexts rather than only mocking collaboration events.
Cover Chromium, Safari/WebKit and touch behavior.
Run repository-required type checks, integration tests, migration checks and public snapshot contract tests.

## 16. Implementation sequence

Implement in these slices:

### Phase 0 — Compatibility and ADR

Prove Lexical/Yjs integration with the actual Byline editor, custom blocks and Payload form behavior. Select the production provider based on evidence.

### Phase 1 — Collaborative writing

Implement authenticated synchronization, persistence, checkpoints, safe initialization, live cursors, avatars and connection status.

### Phase 2 — Revision infrastructure

Implement reliable review/publication revision fencing, comparison improvements, named checkpoints, collaborative attribution and MCP safeguards.

### Phase 3 — Suggesting mode

Implement structured suggestions, inline review presentation, acceptance, rejection, discussion and conflict handling.

### Phase 4 — Alternative drafts

Implement intentional alternative drafts, changesets, three-way merging and the visual conflict resolver.

### Phase 5 — Production hardening

Complete multi-browser testing, compatibility checks, security review, deployment configuration, documentation, accessibility and recovery procedures.
Develop behind a server-controlled feature flag with a safe, tested migration and rollback strategy.
Do not disable collaboration for a Story with unsaved synchronized changes without first safely materializing its latest accepted state.
Implement each phase fully. Do not abandon the project after the compatibility prototype. Keep pull requests focused and independently reviewable.
Do not deploy unfinished collaboration functionality to production.
The final result should make collaborative writing feel natural, while giving the newsroom much stronger editorial accountability and revision control than ordinary document editors.
