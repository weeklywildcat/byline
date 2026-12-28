# The article editor

How a Byline story body is written, stored and drawn. This is the architecture
Byline keeps: one semantic body, one public visual language, one Payload/Lexical
document state.

```text
semantic article-body contract (@byline/article-body, "byline-v1")
        │
        ├── Payload/Lexical authoring adapter (@byline/editor) → Story → Write
        │
        └── @byline/ui rendering primitives and the ArticleBody renderer
                         │
                         ├── exact Live Preview (next phase)
                         └── Astro public site (later: structured stories)
```

There is no "editor block that imitates an Astro block", and Astro never reads
Payload or Lexical JSON. The editor draws the **same** primitives and the
**same** CSS the public page does; it only adds controls around them.

## Packages and what each owns

| Package | Owns | Never contains |
| --- | --- | --- |
| `@byline/article-body` | The `byline-v1` types, the block registry (29 tools), limits, the pure data-table / footnote / reference / outline helpers, the closed runtime validator, the Chart / Map provider allowlist (type, label, description, aliases, family, icon), limits, readiness rules (`finalizeBlock`), credit resolution, a fixture story | Payload, Lexical, React, Next, Astro, CSS classes, components, HTML |
| `@byline/ui` (`/article-body`, `article-body.css`, `newsroom/*.css`) | The article's measure, prose, block frames, the visual primitives (`StoryFigure`, `GalleryLayout`, `ReportedQuoteView`, `PullQuoteView`, `SupportingContext`, `DocumentFigure`, `TimelineList/Item`) and the canonical renderer | Payload or Lexical imports; editing state; "isEditing" branches |
| `@byline/editor` | Payload block configs, the Lexical feature setup, the block editors, the Add menu, `canvas.css` (editor chrome only), and the Payload Lexical → `byline-v1` normalizer | The public renderer |
| `apps/newsroom` | Wiring: the Story screen, the article canvas wrapper, the Media host adapter, the lead-image control | Block logic |

`@byline/article-body` is its own package because `@byline/content` already
depends on `@byline/ui`; putting the contract there would have made a cycle.

Archived HTML stories are `legacy-html` and never pass through any of
this. `normalizePayloadStoryBody` returns their HTML untouched.

## One registry, no scattered switches

`ARTICLE_BLOCKS` in the contract is the one list. Everything else is keyed by
the same `type` through an exhaustive mapped type, so a new block type is a
compile error until it has a part in each adapter:

- Payload block config: `BYLINE_BODY_BLOCKS` (`@byline/editor/schema`)
- stored-field reader and mapping to the semantic block: `fields.ts`
- editor: `BLOCK_EDITORS` (`client/BylineStoryBlock.tsx`)
- public renderer: `ARTICLE_BLOCK_RENDERERS` (`@byline/ui/article-body`)

`packages/editor/tests/editor.test.ts` fails if any registered type lacks one.

## Lexical stays the authoritative state

The story body is Payload's native Lexical field with `BlocksFeature`. Every
Byline block uses one Payload `admin.components.Block` (`BylineStoryBlock`), so
Payload's generic block form never appears. A block editor reads its node with
`useBlockNode` and writes with `node.setFields(..., true)` inside an ordinary
Lexical update. That means:

- the Payload form sees every change, so autosave, drafts, versions, locking and
  publication state are unchanged and there is no second save path;
- Lexical history undoes block edits, insertions, moves and removals. Each
  field edit is its own history entry: Payload feeds its form from Lexical's
  `OnChangePlugin`, which skips updates tagged `history-merge`, so merging typing
  into one undo step would stop those edits reaching the form and autosave;
- the Story header's "Unsaved changes" stays honest: Payload only clears the
  form's `modified` flag after an autosave if nothing called `setModified` while
  the request ran, even a call that changed no data (a re-emitted editor state, a
  field re-announcing its value). `useSettleAutosave` (`ui/story/form.ts`) clears
  the flag when an autosave succeeded and the form's data equals what it started
  with; a real edit mid-save still differs, so it stays unsaved and autosaves
  next. The stray call itself was never traced; the check does not depend on it;
- when Payload marks the story read-only (another user holds the lock), every
  block field is `readOnly`, toolbars and Add controls are not rendered, and the
  article stays readable.

Payload's `+` handle is turned off (`hideAddBlockButton`); its drag handle stays
and moves whole blocks.

## Prose

Allowed: paragraph, H2, H3, bold, italic, web links, bulleted and numbered
lists, with Payload's inline toolbar for a selection. Links are web addresses
only (`LinkFeature({ enabledCollections: [] })`). Subscript, superscript and
inline code stay off: the legacy corpus has no reporting that needs them, and
enabling them is a reviewed decision, not a default. There is no font, size,
colour, background, alignment, indent, column, table, code, HTML or raw-embed
feature, and no permanent formatting toolbar.

## Block schemas

Semantic data (the contract; `packages/article-body/src/types.ts`):

| Block | Data |
| --- | --- |
| `photo` | `{ media, caption, altOverride?, placement: "column" \| "wide" \| "full", phone? }` |
| `gallery` | `{ items: [{ id, media, caption, altOverride? }], fit: "natural" \| "crop" }` (2–24) |
| `reportedQuote` | `{ text, attribution }` |
| `pullQuote` | `{ text, attribution?, presentation? }` |
| `keyFacts` | `{ heading, facts: [{ id, text }] }` (≤12) |
| `context` | `{ heading, body: paragraph[] }` |
| `document` | `{ media, title?, context?, source?, pages: [{ id, page, label }] }` (≤12) |
| `timeline` | `{ items: [{ id, label, title, body, current }] }` (2–25) |
| `dataProject` | `{ project, title, description }` (title ≤200, description ≤600): a published [Byline Data](byline-data.md#story-embeds) Project by ID and this story's own heading and description. Nothing else |

Presentation presets (`phone`, `presentation`, `kind`, `height`, `tone`,
`scrim`, …) are optional, and absent means the block's original look: see
[story-presentation.md](story-presentation.md).

`label` is editorial text ("Fall 2026"), not a date. Gallery columns are not
stored: two photographs pair, larger galleries use the responsive grid by
container width. Photo placement is a fixed choice, never a pixel width.

Stored in Lexical, a block keeps the same fields plus Payload's `id`, `blockType`
and `blockName`; the normalizer copies only allowlisted fields, so `blockName`,
form state and populated Media documents never reach `byline-v1`.

### Context body

The body is stored as plain text with blank lines between paragraphs and edited
as paragraphs in the article's own paragraph slots. Payload's nested rich text
inside a block would have raced with the direct node writes this editor relies
on (focus, autosave and the inline toolbar all belong to the outer editor). The
cost: no links inside Context for now. If links are needed later, add them with a
proper bounded representation rather than nesting an editor.

## Media: the asset owns the facts, the block owns the use

Media owns the file, default alt text, creator, credit, copyright, license,
source, focal point and art direction. A block owns which asset, this story's
caption, an optional alt override and placement. **No credit is stored in a
block**, and a test enforces it. The editor shows the credit resolved from Media
(creator, then credit line, without a "Photo by" lead-in) as read-only text, and
when an asset has none it says so and links to Media; correcting a credit there
fixes every story that uses it.

Choosing, replacing and uploading media uses Byline's `MediaPickerDialog` and
upload endpoint through a host adapter (`BylineEditorHost`, supplied by
`apps/newsroom/src/ui/story/editor-host.tsx`). Payload's raw Media picker is
never shown. The Story's lead image uses the same experience and still writes
the real `featuredMedia` field.

## Insertion

`/` and the Add menu are one menu. Both draw the same list
(`packages/editor/src/insert-tools.ts`) with the same rows and the same search,
so a tool added there appears in both. The list is Text (text, heading,
subheading, bulleted and numbered list), then every story block grouped by
editorial task (Media, Explain, Data & visual, Structure & interact), then
References (footnote, source). A search reads names first, then the registry's
aliases: `/h2`, `/photo`, `/map` and `/pdf` all work.

- **Slash.** `client/slash.tsx` opens the menu at the caret and uses what is
  typed after the `/` as the search; focus stays in the story. Escape leaves the
  typed text alone. A slash query cannot contain a space. Payload's own slash
  menu is emptied by `BylineCanvasFeatureClient` and draws nothing.
- **Add menu.** A `+` appears beside the paragraph being written (pointer
  devices), and an always-visible Add bar sits under the story. On touch or
  narrow screens it opens in a bottom `Sheet`.
- **Where it goes.** On an empty line, a heading or list takes that line. On a
  written line it starts a new one below, as a block does. A `/` typed at the
  very start of a written line changes that line instead.
- While suggesting, only the Text tools are offered: suggestions cover words.
- Blocks are inserted through Payload's `INSERT_BLOCK_COMMAND`, so every path
  creates identical nodes.

A newly inserted block takes focus in its first field. Until it appears,
Payload fetches its form state from the server first, so the canvas clears the
caret on insertion; text typed in that gap no longer lands in the paragraph
below.

## Selected-block controls

A selected block gets a small toolbar over the margin (never over content),
showing the block's name and its actions, and a More menu:

- `ButtonGroup`: related actions (Replace, Add event, Page reference).
- `ToggleGroup`: exclusive choices (Column/Wide/Full, Whole/Even grid).
- `DropdownMenu`: Move up, Move down, Remove, and the Context heading choices.
- `Popover` on a pointer, `Sheet` on touch: secondary settings (alt text) and
  **Presentation**, the one surface for a visual block's presets
  ([story-presentation.md](story-presentation.md)).
- `Tooltip`: icon labels. `Empty`: unfinished media. `Attachment`: the chosen PDF.
- `Badge`: "Not published yet" / "Left out" beside a calm one-line reason.

There is no permanent inspector. Everything needed to finish a block is typed
where the reader sees it: the caption under the photograph, the quote in the
quote, the attribution under it, the heading in the heading, each fact in its
row, each timeline event in the timeline, the document's title, context and page
references beside the file. Removing a block is a document edit with an Undo
toast, not a confirmation dialog.

### Incomplete blocks

Drafting is forgiving; publishing is strict. Unfinished blocks save, autosave
and stay editable, with a short note under the selected block. When the body is
normalized, `finalizeBlock` leaves out anything incomplete and reports why: a
Photo without a photograph, a Gallery under two usable photographs, a quote
without text (or, for a Reported Quote, without a source), empty fact rows, a
Document that is not a PDF, timeline events with only a date label. An
unfinished block never becomes malformed public output.

## Timeline interaction

Timeline keyboard behavior: Enter moves
label → headline → explanation → the next event, and adds one after the last (up
to 25); add above and below; duplicate; move earlier and later (toolbar and
Alt+Shift+↑/↓); remove; mark the single Latest event; live-region announcements;
focus follows the changed event. No drag-and-drop is required. Gallery photos and
Key Facts rows reorder with buttons and Alt+Shift+arrows too.

## Shared CSS, not copied CSS

`packages/ui/article-body.css` holds the article shell (the `byline-content`
container every breakout measures against), the 760px story column, prose
typography and the block frame. `article.css` imports it for the public site and
Preview as Byline; the newsroom imports it for the Story canvas. The feature
partials (`figure.css`, `context.css`, `story-base.css`, `timeline.css`,
`document.css`) style the provider-neutral classes (`.byline-photo`,
`.byline-gallery`, `.byline-reported-quote`, `.byline-pull-quote`,
`.byline-key-facts`, `.byline-context`, `.byline-document`, `.byline-timeline`)
beside the legacy `.wp-block-*` selectors at the same specificity, so existing
Archived article HTML remains renderable.

`packages/editor/src/canvas.css` does only two things: cancels Payload's own
editor styling where it would change the article (its Lexical theme sizes,
colours and list indents), and draws editor chrome (selection, toolbars, inline
fields, notes, insertion). If a rule there changes how published content looks,
it belongs in the shared CSS instead.

The newsroom compiles `rem` to `px` for its Byline stylesheets, because Payload
pins the admin root font to 13px; that is how the canvas reaches the public
site's sizes. The site's font files are served from
`apps/newsroom/public/fonts` (a symlink to `apps/web/public/fonts`).

## Accessibility and touch

Every pointer action has a keyboard path; every icon control has a name; edits
are announced through one polite live region; focus rings and reduced-motion and
forced-colors rules are explicit. At touch or phone widths the toolbar sits in
the flow with 44px targets, row and item actions are always visible for the row
being edited, and the Add bar is sticky, so nothing depends on hover or `/`.

## The Story form and nested forms

The Story screen lives inside Payload's document `<form>`. The existing
`keepSubmitsInByline` guard stays on the Story root, every button is
`type="button"`, Enter in single-line fields is handled, and the Media picker is
mounted by the shell in its own layer. The browser suite watches for any
non-autosave write to the story.

## Why Payload Views are not foundational

Payload 3.92.1's Views are experimental. The contract between editor and
renderer is Byline's `byline-v1` plus shared primitives and CSS, so removing or
changing Views could never change stored data or public rendering. Astro does
not depend on Payload Views, JSX converters or node maps.

## Why Scrollytelling is not a block

Scroll-driven
stories are repository visual stories (`packages/story-presentations/src/`). No
Scrollytelling block exists in the registry, and the normalizer reports an
unknown block type instead of dropping it silently. Interactive is not part of
this slice; when it comes, it keeps the uploaded-document, sandboxed,
text-alternative, role-restricted model and does not shape the ordinary block
model.

## Normalization boundary

`normalizePayloadArticleBody(state, { media })` turns stored Lexical state into
a canonical `ArticleBody`: it maps allowed prose, the eight blocks and their
Media references in order, finalizes every block, and returns `issues` for
anything it does not know (unsupported nodes and formats, unsafe links, left-out
blocks) rather than dropping it silently. `collectMediaIds` lists the assets to
resolve first; `articleMediaFromPayload` builds the media record from a Media
document (the host chooses `src`). Media references stay provider-neutral here. Public same-origin static URLs are
assigned later when the Astro build materializes referenced prepared renditions
into its Cloudflare asset bundle.

## What exact Live Preview consumes next

```text
unsaved Payload Story form
          ↓
Payload Story normalizer        (normalizePayloadStoryBody, plus story fields)
          ↓
canonical PublicStory + ArticleBody
          ↓
@byline/story-presentations
          ↓
custom override → Feature / Immersive / Split → Standard
          ↓
exact private preview iframe
```

The body from this slice drops straight into that path: the renderer reads only
`ArticleBody`, and there is no preview-only block renderer.

## The final authoring surface (Phase 9, blocks)

All 29 tools, inline footnotes and inline Source references use the same machinery. Shared pieces, each
small and used by several tools: `InlineText` (typed where readers see it),
`BlockShell` (toolbar, readiness note), `SettingsSurface` (a Popover, or a
bottom Sheet on touch; `SecondarySetting` and the Footnote note use it),
`ChoiceToggle`, `ImageSlot` / `ImageActions`, `ParagraphFields`, the pure
`items.ts` and `data-table.ts` list models, and a record store per kind of
record (Media, Stories, Polls) in the editor host. The host also supplies
`canUsePrivilegedBlocks`, story and poll search, and the interactive registry
as plain data.

- **Insertion** is the shared menu described under [Insertion](#insertion), and
  searches reporter words (graph, map, stats, methodology, compare, interview,
  YouTube, read more). Privileged tools are not offered to staff.
- **Data Project** (Data & visual; any staff writer): the Add menu's Command in a
  wide Popover (a bottom Sheet on touch), searching title, description and
  presentation name, grouped Published / Unpublished changes / Drafts through
  the host's `searchDataProjects` (`GET /api/byline/data/projects?search=`;
  one project's facts: `/projects/:id/choice`). The first choice fills the
  story's heading and description from the project's title and deck; replacing
  the project moves only copy still equal to the old project's own
  (`dataProjectSelection`). The canvas draws the project's real presentation
  through the host's `renderDataProject` (the private `/preview/data?embed=1`
  frame, which sizes itself, is sandboxed so no link can leave the editor, and
  shows published data whenever the project has a published version). A draft
  project may be chosen while writing but is a blocking note
  ("Publish this Data Project before publishing the story."); unpublished
  changes are informational (readers see the published version). The server
  applies the same rule at publication (`embeddableDataProjects`).
- **Footnotes** use Payload's supported inline blocks: a Footnote button in the
  selection toolbar plus the insert menu's entry. The reference is edited through its
  own Popover/Sheet; closing an empty one removes it.
- **Chart / Map** never loads a provider frame in the canvas: it shows the
  fallback graphic or a labelled placeholder and a "Preview" badge. Live Preview
  runs the same enhancer in preview mode.
- **Before / After** runs the public enhancer in the canvas, so the divider is the
  real native range input; a "Show both complete" note appears when the two
  photographs' shapes differ.
- **Annotated Image**: click the photograph (once the block is active) or use Add
  marker; drag a marker (one edit when released); arrows move 1%, Shift+arrow 5%;
  `[` and `]` reorder; Delete removes; Enter jumps to its note.
- **Data Table**: Tab, Shift+Tab, Enter; Alt+Shift+arrows move rows and columns;
  pasting copied cells (or "Paste table") fills the grid and clips at the bounds.

Every edit is an ordinary Lexical `setFields(..., true)` update, so undo,
autosave, versions and Live Preview behave as for the first eight. Stored table
cells use a JSON array per row; no other field uses a side channel.

`normalizePayloadArticleBody(state, { media, references })` also resolves the
reference table and registered interactives; `collectMediaIds` and
`collectReferenceIds` read the one exhaustive `blockMediaIds` / `blockStoryIds` /
`blockPollIds` / `blockDataProjectIds` in `@byline/article-body`, so a new block cannot be missed by media
readiness. `validateArticleBody` is the closed runtime validator for a complete
public body (unknown properties, node or block types, `captionsConfirmed`,
Lexical or Payload fields, unresolved media or references are errors).

## Not done yet

Snapshot v2 (the structured body as the native Payload build format, v1/v2
negotiation and parity), the public Astro build's client loading of repository
interactives, the Payload-side poll vote transport (Phase 11: an open poll
renders and hydrates with the existing widget, but there is no Payload vote
endpoint yet), and the full browser torture-test suite. See
[architecture](architecture.md).

## Testing

```sh
npm run test:article-body       # contract, readiness, boundary
npm run test:editor             # registry completeness, round trip, normalizer, insert menu search
npm run test:frontend           # includes the ArticleBody renderer tests
npm run test:browser --workspace @byline/newsroom   # needs a running newsroom
```

The browser suite (`apps/newsroom/tests/browser`) authors a full story through
the UI. It runs against a live newsroom and database with the local editor
account, so it is not part of `npm test`; set `BYLINE_EDITOR_E2E_URL` and, to use
installed Chrome, `BYLINE_PLAYWRIGHT_CHANNEL=chrome`.
