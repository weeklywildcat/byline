# Editorial design system for story tools

One recognizable language for everything a story can show: serif reporting,
sans-serif labels, ink and white space, one accent. A dramatic photograph and a
contextual note differ in **weight**, never in **dialect**. The rules below are
implemented once, in `packages/ui/src/newsroom/figure.css` (tokens, captions,
credits, labels) and the per-feature partials beside it, and they apply
identically on the public article, in the editor canvas, in Preview as
Byline and in the Payload newsroom's Story editor canvas, which loads the same
stylesheets (`article-body.css` plus the partials) instead of restating them;
see [article-editor.md](article-editor.md).

## Three weights

| Weight | What it is | How it looks |
| --- | --- | --- |
| **Prose** | Paragraphs, headings, lists | 720px measure, Newsreader body, Erode headings |
| **Supporting context** | Key facts, margin notes, Context boxes, tables, timelines, footnotes, related coverage | An Erode heading or a small accent label, one mark of its own (below), and space around it. No box, no background, no rule on top. Body text one step smaller (1.05rem). Sits in the prose measure, or beside it at wide widths. |
| **Major visual moment** | Wide and full-bleed photographs, galleries, Feature Media, annotated images, comparisons, charts and maps, interactives, Chapters | Breaks out to 1140px (`alignwide`) or the full canvas (`alignfull`), with `--story-moment-space` (2.25-3.5rem) above and below. No frame or border around photographs. |

Widths stay 720 / 1140 / 1440. The measure lives in
`packages/ui/article-body.css`, shared by the public page and the Payload
editor canvas, with the provider-neutral block classes (`.byline-photo`,
`.byline-gallery`, `.byline-context`, ...) styled beside the legacy
`.wp-block-*` selectors. A feature earns `alignwide` when seeing it large
changes what the reader understands (a photograph, a comparison, a map); it
stays at 720 when it is reading (a timeline, a table of facts).

## Figure language

- **Caption** says what is shown: Newsreader, 0.9rem, muted, left-aligned under the
  left edge of the media (under a full-bleed figure it joins the 720px reading column).
- **Credit** says who made it: Mona Sans (`--font-ui`), 0.78rem, soft muted, on its
  own line (`<p class="photo-credit">Photo: Name</p>`). The credit is **never saved
  in block markup**: the renderer resolves it from Media when the article
  renders (creator, then credit line, as for Core images), so a corrected credit
  reaches every story and the same photograph is never credited two ways.
- **Source and notes** (charts, maps, documents) use the same two lines: a source
  line in the caption voice, notes below it, then a credit.
- **Label** (`.byline-kicker`): Mona Sans, 0.72rem, 700, 0.08em tracking, uppercase.
  Used for dates, numbering and the name of a context box. At most one label per
  element. The accent colour belongs to labels, links, marks and figures, never to
  a block's heading.
- **Alt text** describes the photograph; the caption never doubles as alt text.

## The semantic blocks

The Payload newsroom's tools follow the same three weights. Prose-weight
reading material: Key Numbers, Comparison, Related Coverage, Expandable, Data
Table, Audio, Editor's Note (accent label and italics, never a coloured alert box),
Margin Note (small type, floated into the margin at wide container widths, in
order when narrow) and footnotes (superscript links, one ordered list at the
end). Major visual moments: Feature Media (Split, Breakout, Spotlight,
Sticky), Video, Chart / Map, Annotated Image, Before / After and Chapter
(photo, text or split; full-bleed, headline on the shared scrim, never
arbitrary positioning). How strongly each one interrupts the column is a
small set of presets, never CSS knobs: see
[story-presentation.md](story-presentation.md). Their CSS is
`newsroom/story-blocks.css` and `newsroom/story-presentation.css` beside the
existing partials; Chart / Map, Annotated Image and Before / After
reuse `visualization.css`, `annotated-image.css` and `before-after.css`.

## One mark each

A block is recognised by its type, not by a container. Filled panels read as an
app; a rule over everything reads as a form. So each block has one mark of its own:

| Block | Its mark |
| --- | --- |
| Pull Quote | Large Erode italic; an accent quotation mark when someone is named |
| Reported Quote | The same quotation mark, smaller, hanging in the indent |
| Key Facts, Context | A large side heading beside the text (above it when narrow); facts take square accent markers |
| Key Numbers | Very large accent figures, which never break across lines |
| Final Score | A scoreline: two sides across the column, the winner's score in the accent |
| Event | The day of the month, set large, beside the details |
| Document | A drawn page beside the title, as a paper reproduces a document |
| Timeline | One axis with solid markers; the latest is ringed in the accent |
| Expandable | A plus that becomes a minus, and an Erode summary |
| Related Coverage | The photograph leading each headline |

A hairline is used only where it keeps two things apart: table rows, the two
sides of a Comparison or a Final Score, and chart gridlines.

## Tokens (defined in `figure.css`, available to every partial)

`--story-sans`, `--story-serif`, `--story-headline`, `--story-rule`,
`--story-rule-strong`, `--story-muted`, `--story-soft`, `--story-accent`, `--story-second` (the second data colour),
`--story-tint` (a player or a file still loading), `--story-axis` (axes and gridlines),
`--story-space` (1.6em, inline material), `--story-moment-space`,
`--story-media-gap` (10px, media to caption), `--story-motion` (160ms ease-out,
zeroed under `prefers-reduced-motion`). Use these instead of new literals.

## Restraint

- Square photographs; no rounded corners except circular markers and handles.
- No borders around photographs. A hairline is allowed around a white-background
  static graphic (a chart export), where it defines the edge.
- No gradients except the scrim that keeps overlaid headline text legible.
- No cards: separate with space and type, not a bordered or tinted box, and not a rule on top.
- Colour: ink, muted ink, hairline, and the accent. Charts add one grey. Nothing else.

## Motion

Motion explains, it does not decorate. The only motion in a story is
the Before / After divider following the pointer, and focus and selection
changes. Nothing animates on scroll and nothing hijacks scrolling. Scroll-driven
storytelling is a flagship visual story's own code (see
[custom-story-presentations.md](custom-story-presentations.md)), held to the same
rules: ordinary scrolling, content readable in order without it, and reduced
motion respected.

## CSS rules for contributors

1. Generic rules (tokens, captions, credits, labels) are scoped with `:where(.byline-article-view .article-body, .editor-styles-wrapper .is-root-container, .byline-page-content)`: zero specificity, so a block can refine them without an override. A *style variant* of a Core block (Pull Quote, Key Facts, Context Box) uses the same scope as a plain `:is()` selector so that it beats the generic Core element rule in `article.css`. Never win with `!important` or by lengthening a selector. Byline's own classes (`.byline-timeline`) need no scope.
2. One owner per feature: `packages/ui/src/newsroom/<feature>.css`. Do not restate caption, credit or label typography; extend `figure.css`.
3. Layout is container-based (`100cqw`, `@container byline-content`), not viewport-based, so the editor canvas, the preview iframe and the public page agree.
4. Every interactive element has a visible `:focus-visible` outline (`2px solid var(--story-accent)`, 3px offset) and a 44px minimum target.
5. Forced-colors and reduced-motion each get an explicit rule where they matter.

## Authoring contract

This contract binds the Payload newsroom editor too: `@byline/editor` meets it
with shadcn components in place of the original editor's (empty state = `Empty` with Choose
from Media / Upload; toolbar = `ButtonGroup`, `ToggleGroup`, `DropdownMenu`;
secondary settings = `Popover`, or `Sheet` on touch; no inspector). The editor
adds controls around the article and never restyles it.

The block canvas is the editor. A writer should be able to build and revise any
story tool without opening the sidebar.

1. **Empty state.** the original editor's own `MediaPlaceholder` (upload, library, drag
   and drop) with one sentence saying what the block is for. No custom upload buttons.
2. **Selected state.** The canvas shows the block as readers will see it, using
   the real public CSS. Controls appear on the canvas, next to what they change:
   captions, titles and explanations are typed where they appear.
3. **Toolbar.** Contextual actions: replace photograph (`MediaReplaceFlow`),
   add / duplicate / move / remove an item, switch a mode. Icon buttons with labels.
4. **Sidebar (Inspector).** Secondary settings only: alt text, image fit, labels,
   advanced options. Nothing needed to finish the block lives only in the sidebar.
5. **Items** (markers, steps, events) are selected on the canvas; the selected
   item shows a compact editor (popover or inline), never every field of every item.
   Reordering is a toolbar button and a keyboard shortcut as well as dragging.
6. **No lost work.** Text fields keep what is typed locally (`StoryTextControl`,
   `StoryCaption`); stale responses never overwrite typing; a removed attachment
   shows a warning, not a silent blank.
7. **Defaults are finished sentences.** Placeholder copy tells the writer what to
   write, not what the block is.
8. **Accessible by default.** Keyboard operation for every pointer action, labels
   on every control, live-region announcements for add / move / remove.
