# The Story screen

A Story has two workspaces, **Plan** and **Write**, as tabs under the Story header. Plan is where a story is prepared, reported and coordinated; Write is the article. They are places to work, not lifecycle stages: moving between them never submits, publishes or changes the Story's stage. Review, History, Performance and a Transcript are focused views with a way back, never tabs.

Code: `apps/newsroom/src/ui/story/` (`StoryScreen`, `StoryHeader`, `PlanWorkspace`, `WriteTab`, `story-view.ts`), `apps/newsroom/src/ui/reporting/` (the Reporting notebook, `SavedQuotes`) and `packages/newsroom-screens/src/story-context/` (`StoryPlan` and its shared section components).

## Header {#header}

The same compact header sits over Plan and Write. The top bar's breadcrumb says where you are: **Stories › the Story's headline** (live as you type, "Untitled story" until it has one); in a focused view the view's name is added and the headline is the way back.

The header holds the lifecycle stage, writers, editor and deadline, the save status, and **one** primary action for this reader right now: Accept pitch, Start drafting, Submit for review, Resubmit, Review submitted version, or Publish. Whose move it is in review ("Waiting for Copy desk", "Changes requested") is a labelled link that opens Review; when a review exists and there is no other status, a **Review** link does the same.

**Right-click the stage** (the colored badge) for the moves available to you: the primary action, then Put on hold and Drop, or Resume. Editors also get **Move to stage** (the editor override; it closes any open review, History records it, and the toast has Undo). The badge is tinted by stage; the stage is always written out.

**Preview** is a direct button beside the save status, never in a menu: Preview (eye) opens Payload's Live Preview, and the same button becomes **Close preview** (X) while it is open, icon-only with its name on a narrow header ([story-presentation.md](story-presentation.md#preview)).

Everything occasional is in **one** overflow menu (**More story actions**): Story details, View history, Open in Field Mode, Put on hold, Drop, and, before Ready, Publish now without review. Publication actions (Schedule, Unpublish, Move to trash) are the last group and are reachable in every stage for anyone who may publish. **Move to trash** is Payload's recoverable delete, distinct from editorial Drop.

Review feedback a writer must act on sits under the header, above the tabs, in both workspaces.

## Plan | Write {#tabs}

The tabs are the newsroom UI kit's shadcn `Tabs` (Base UI underneath), line style, and follow the WAI-ARIA tabs pattern: arrow keys move between them and activate them, the active tab is the one in the tab order, each has a labelled tab panel. They stay visible and directly selectable at every width (never a dropdown). Each tab switch is a history entry, so Back and Forward move between Plan and Write.

**Write is never unmounted.** Its panel is kept mounted and only hidden while Plan or a focused view shows, so the Lexical editor keeps its unsaved changes, undo history, selection, plugins, autosave and lock. Each workspace keeps its own scroll position. Plan mounts when shown.

### Which workspace opens {#default}

| Address | Opens |
| --- | --- |
| `?view=plan`, `?view=write` | that workspace |
| `?view=plan&section=reporting` (`brief`, `todo`, `activity`) | Plan, at that section |
| `?view=review`, `?view=history` | that focused view |
| `?transcript=<id>` | the transcript, focused, over Plan |
| nothing | the Story's default |

The default, decided once per visit and never from the lifecycle: a Story with no article text yet (a new Pitch) opens **Plan**; otherwise the workspace this reader last used on this Story; otherwise **Write**. "Last used" is reader UI state in Payload Preferences (`byline:story:workspace:v1`, the most recent 100 Stories, normalized on read), like Stories saved views: no Users field, migration or endpoint.

### Older links

Every older address still lands where it meant: `?view=reporting`, `?tab=reporting`, `?appointment=<id>` and `?capture=<intent>` open Plan at Reporting (an appointment opens its dialog, a capture starts it); `?tab=plan` opens Plan; `?tab=production` opens Plan at To do, where media assignments now live; `?tab=write`, `?tab=live` and `?tab=publish` open Write; `?tab=history` opens History; `?tab=reporting&transcript=<id>` opens the transcript. Moving anywhere writes the canonical address.

## Plan {#plan}

Four sections in reading order, each in its own card (the UI kit's shadcn `Card`). **Jump to** links at the top move between them (and focus the section heading). They stay pinned under the app header while Plan scrolls, and mark the section in view, so a long Plan (on a phone especially) never needs a scroll back to the top. Every add is a labelled button (Add task, Add media assignment), never an icon alone.

- **Story brief.** The **Angle and assignment** (the plan's brief: the central question, what to find out, who to talk to, open questions), edited in place and saved as a planning record. Beside it: reporters and section (editable through the same autosaving Story form as Write), anyone else working on the Story (whoever has its media, tasks or interviews), the editor, deadline and publication target (editors change them here), and a schedule if there is one. Read-only users see the existing values. Under it, what the Story is expected to deliver (its type and its media assignments: "Article · 2 photos · 1 graphic") and its background links.
- **Reporting.** The Story's reporting notebook ([reporting](reporting.md)): search, capture (note, recording, file, photo, link, transcript import), Up next, the chronological material feed, sources with ground rules, appointments, and the Story's saved quotes with whether each is verified. **Open in Field Mode** is here, labelled. A transcript opens as its own focused view with **Back to Plan**; the transcript editor is never squeezed into a column.
- **To do.** Tasks (the checklist, one click to check off), interviews and appointments still to happen, how many sources haven't been interviewed, and photos, video and graphics (media assignments, with who, when and status). Each row is the existing record and opens its existing dialog; nothing is copied into a second list.
- **Activity.** **Questions and notes** (the Story's private discussion; a note stays open until someone resolves it) and the latest **Recent changes**, with **Full history** for the audit trail.

## Write {#write}

The article: label, headline, deck, byline, section, topics, story type and **Story mode** (Standard / Live; only editors change it, and Live coverage keeps its own setup, desk and publication rules), the lead image with its caption and alt text, the body with its blocks, and the optional "How we reported this" note. Workflow forms never sit inside the article.

Write keeps the article centered without a duplicate planning or reporting sidebar, at every width. The brief, checklist, media assignments, notes, sources, transcripts and saved quotes are in Plan. Writers can open a saved quote’s transcript to read or copy it, then return to Write without losing their edits.

### Writing together

When a Story is shared, several people write in it at once, and a panel beside the article holds suggestions, comments and alternative drafts (`?view=write&panel=suggestions|comments|drafts`). The header adds who is here, your mode (Writing, Suggesting, Viewing) and a button for the panel. See [collaborative-writing.md](collaborative-writing.md#the-story-screen). A Story that isn't shared looks and works as it always has.

### Focus mode

In Write, choose **Focus mode** beside the workspace tabs. Navigation, workflow actions, planning metadata and review notices step out of the way; the same article editor remains mounted. The compact sticky toolbar retains the save status, Preview and **Exit focus mode**. Escape also exits when no editor popup or dialog is open. Focus is temporary for this Story visit, never a lifecycle stage, URL view, separate draft or persisted sidebar preference.

### Starred stories

The star in the story header (and **Star story** / **Unstar story** in the existing Board and List action menus) adds or removes a personal shortcut. Stars are a bounded list of Story IDs in the signed-in account's native Payload Preferences, not a Story field. The **Starred** view in Stories and the Story switcher queue includes all readable starred stories, even finished published ones. Search and other filters still apply. A star grants no access to a story and never changes its workflow, authorship, version history or public projection.

## Focused views

| View | Reached from | Way back |
| --- | --- | --- |
| Review | the header's Review action or status link, a notification | Back to story (a decision also returns) |
| History | overflow menu → View history | Back to Plan / Back to Write |
| Performance | overflow menu → Performance (`?view=performance`) | Back to the workspace you came from |
| Transcript | Plan's Reporting | Back to Plan |

History also names versions, compares any two and puts one passage back ([collaborative-writing.md](collaborative-writing.md#versions)).

Performance is a published Story's audience from Google Analytics ([docs/google-analytics.md](google-analytics.md)): readers right now, views and readers over time, how readers found it, referrers, devices and, when Byline measures reading progress, how far they read. Whoever can open the Story can see it; the publication-wide Analytics desk is separate (editors). An unpublished Story says Performance starts after it is published. History holds versions and restore, the Front Page, Distribution and corrections, the Story's notes and its full activity. The article stays mounted underneath all of them.

## Story details

Story details (overflow menu) is the secondary place for advanced settings: stage and publication state, the editor override, **Appearance** (presentation, headline position) and **Publishing** (schedule, the public URL and its redirects, publication checks). Routine reporting and workflow never move there.

## Where things moved from {#moved}

The Story used to be one page with a Story Context rail and Reporting as a focused mode (and, optionally, a legacy Write / Plan / Production / History tab bar). The legacy view is retired; its stored preference is ignored.

| Before | Now |
| --- | --- |
| Reporting button and `?view=reporting` | Plan → Reporting |
| Story Context (rail or Sheet): Angle, reporting, media, checklist | Plan → Story brief / Reporting / To do |
| The article's Quotes Sheet | Plan → Reporting → Saved quotes |
| Production (media assignments) | Plan → To do |
| Lead image, captions, alt text | Write |
| Presentation, URL, publication checks | Story details → Appearance / Publishing |
| Review | the header's Review action and status link |
| Social and newsletter distribution | the Distribution Center, and History |

## Responsive {#responsive}

Layout follows the Story container's measured width, never the device. Checked at 390, 600 (a narrow iPad Split View window), 820, 1024, 1194 and 1440px: no horizontal scrolling, both tabs and the primary action on screen, touch-sized tabs, and nothing essential behind an unlabelled icon.

## Peek {#peek}

Opening a Story from the Board or a list can preview it first. Peek is deliberately light: identity and stage, writers, editor and deadline (editable where the reader is allowed), **Next** from Story Attention, **Preview** when the Story has a public URL, and **Open story**. Tasks, reporting, files and activity belong to the Story.

## Board

The Stories Board has one column per lifecycle stage (On Hold and Dropped are columns too; empty ones collapse). Cards can be dragged, and always have a **Move to** menu so dragging is never required. Staff are not offered Review or Ready. A card shows its one main signal.

## Forms inside the Story

The Story screen renders inside Payload's document form, so a native `<form>` submit would be caught by it and reload the Story. Inline composers (note, link, transcript, review reply) use `InlineForm`: explicit `type="button"` saves, Enter saves single-line fields, Cmd/Ctrl+Enter saves multi-line ones, Escape cancels. Dialogs and Sheets that portal out of the document form may use a normal form.

### Preview a saved version

In **View history → Versions**, choose **Preview** beside any saved version (including autosaves). The private, read-only preview opens in a new tab using the shared article renderer and the saved version’s article fields. It does not subscribe to the current draft or restore anything. Linked media, data and presentation styles are not archived with a version and may have changed. Return to History and use **View details → Restore to draft…** only if you intend to replace the working draft.
