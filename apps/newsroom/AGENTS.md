# apps/newsroom

The private Byline newsroom uses Payload, Next.js, and PostgreSQL. The public site is a separate Astro export built from a snapshot. See [architecture](../../docs/architecture.md).

## Rules

- **Byline owns the experience; Payload supplies infrastructure.** Use Payload's
  Versions, Drafts, Autosave, scheduled publish, document locking, Jobs Queue and
  Access Control natively. Never build a second one.
- **Access control is server-side.** Every collection, field, custom view and
  endpoint checks the user (`src/access`). A custom admin view is not protected by
  being inside the admin; call `requestUser(req)` and read through the Local API
  with `overrideAccess: false`.
- **Story context** (`src/access/story-context.ts`) is the shared check for managers (editors, creator, assigned editor,
  contributors via linked person), participants (assigned work only) and
  everyone else. Extend it; do not add parallel checks.
- **Workflow and planning live on `story-plans`, not on `stories`.** Payload draft
  saves write only the versions table, so anything that must change immediately,
  survive version restores and drive access (workflow, editor, deadline,
  planned publication, brief, links, the contributor team) is on the unversioned
  plan. Never put newsroom state back on the versioned story.
- **Dates:** a deadline or appointment window is date-only text and is never
  converted to an instant. Exact times are UTC instants, read in the newsroom
  timezone (`BYLINE_NEWSROOM_TIMEZONE`), never the browser's.
- **IDs:** only the controlled import (`context.bylineImport`) may choose an ID;
  run `advanceIdSequences` after importing. Sequences never move backwards.
- **Wildcat Polls** ([docs/wildcat-polls.md](../../docs/wildcat-polls.md)) is `/admin/polls` (Poll Studio) plus the
  respondent routes `/poll` (device setup by pairing code or a Byline login that hands off to kiosk), `/poll/<key>` (web link; `/polls/s/<key>` still works) and `/polls/kiosk`
  (their own root layout, never the admin). Definitions are
  Payload collections (`poll-surveys`, immutable `poll-versions`, `poll-locations`); sessions, events and answers
  live in `byline_poll_*` tables (`src/polls/db.ts`), never collections, and never in a public projection or
  `public/tracking.ts`. Decide access only in `src/polls/access.ts`. A kiosk holds a session-scoped credential and
  no Byline session: pairing (`claimPairing`, a single-use six-digit code stored only as an HMAC, throttled) gives an
  anonymous device that credential, and `startKiosk` ends the account's session in the same response. Never execute anything from an
  uploaded workbook; the parser and expression engine in `src/polls/engine` are the only readers. Questions and
  Logic share the Build draft and revision fence. The Logic Map projects the existing question and section
  `relevant` expressions. Its node positions belong in Payload Preferences.
- **Writing together** ([docs/collaborative-writing.md](../../docs/collaborative-writing.md)): `src/collab` is the shared draft and its
  server, `src/writing` is suggestions, versions, comparing and alternatives, `src/ui/collab` is the screen. Before anything that
  needs an exact revision call `checkpointStory`; read with `readDraft` and change with `changeDraft`. Decide access only in
  `src/collab/access.ts`. Never import Yjs from code every admin page loads.
- **Nothing private enters a public projection.** Public snapshot/live/poll
  projections use explicit allowlists.
- **Byline UI, Payload underneath.** Payload owns infrastructure and the
  form/document lifecycle. `@byline/newsroom-ui` owns the staff-facing
  component system. The canonical app shell is shadcn/Base Nova. Raw Payload
  navigation is administrator fallback; raw Story routes also serve the native
  Story form and remain accessible to editors. Use Payload's extension points
  (providers, `Nav`, `header`, dashboard, list and custom views, custom Field
  components) and its hooks (`useField`, `useForm`, `useDocumentInfo`) so
  form state stays Payload's. Do not replace the template, the Edit view or
  the document root: the Story screen is the custom Field of a presentational
  collapsible.
- **One shell** (`src/ui/shell`): the provider
  (`BylineShellProvider`: query cache, shadcn `SidebarProvider`, Create,
  Search), the sidebar (`BylineNav`/`BylineSidebar`), the sticky header
  (`BylineAppHeader`). Do not add a second global sidebar; reuse these primitives for additional contexts.
- **One SidebarProvider, contextual composition.** `BylineSidebar` keeps one
  outer `Sidebar collapsible="icon"` and chooses its contents from the route
  and viewport (`ui/shell/layout.tsx`). Normal screens get the global app
  sidebar (256px). Icon-only navigation (the collapsed sidebar and every
  workspace's icon rail) leaves out the Publish desks. A wide Story workspace (a saved story, viewport ≥1300px)
  gets shadcn `sidebar-09`: the global icon rail (`BylineIconRail`) plus the
  Story list (`StorySwitcherContent`), 350px. Collapsed, it is the icon rail
  only. A narrow Story workspace keeps the normal global sidebar plus a
  temporary Story switcher Sheet. Never mount a second provider or sidebar
  state; never let a screen own sidebar state; the viewport is never a
  collapsed preference. New contextual modes join `ShellLayout` only when
  their screen exists.
- **Collections** (`/admin/collections`,
  [docs/collections-workspace.md](../../docs/collections-workspace.md)) are the
  canonical private reporting projects, labelled **Projects** in every piece of
  newsroom copy; keep the `collections` slug, routes and API paths. Milestones
  and the append-only decision log change only through the locked endpoints in
  `src/projects/records.ts`; their activity is written to the shared activity log. Coverage/Series is only optional
  `collections.publicPresentation`; never restore a separate `coverages`
  authority or a staff Coverage destination. `collections.stories` owns ordered
  membership; interviews/resources are shared records and work uses `tasks`.
  Collection membership grants no Story access. Use `access/collection-context.ts`
  for decisions; contacts and tasks retain their narrower access.
- **Activity** (`/admin/activity`, `/admin/staff/:id`,
  [docs/newsroom-activity.md](../../docs/newsroom-activity.md)) is one log
  (`story-activity`, slug kept) plus Story versions read in place. Write rows
  only through `recordActivity` with the change's own `req`, so they share its
  transaction and attribution; add new actions to `src/activity/catalog.ts`.
  The offline historical importer is the sole exception for reviewed legacy
  rows: it preserves source provenance and original time in its own locked
  transaction without creating Story versions or emitting native activity.
  Attribution comes only from `req.context` set by the MCP transport from the
  grant's registered client, never from tool arguments, headers or announced
  client names. Apps are never actors, staff accounts or bylines. Read activity
  as the viewer and keep reporting rechecks, filter options and profile counts
  within what the viewer can read. Keep it out of public projections. No
  leaderboards, scores or streaks.
- **Meetings** (`meetings`, `src/meetings/`) live on the Calendar
  (`?meeting=`), with no navigation item of their own. The agenda is read live
  as the reader and never stored; action items are `tasks` with `meeting` set,
  never a separate record. Decisions reuse `appendDecisions`; notes saves send
  `expectedUpdatedAt`. Keep meetings out of public projections.
- **Assignments** (`/admin/assignments`,
  [docs/newsroom-coordination.md](../../docs/newsroom-coordination.md)) is a
  read model over stories, tasks, appointments, interviews, production,
  review runs and distribution items, loaded as the user. It owns no record:
  every action goes through the owning collection with `overrideAccess: false`
  under a row lock, one result per item. Map domain statuses to the shared
  states in `assignments/model.ts`; never add a status field to it. Newsroom
  tasks (no story, no Collection) are `tasks` rows with `createdBy`.
  `acknowledgedBy` and `blockedReason` live on tasks, appointments and
  production; `guardAcknowledgments` lets people change only their own
  acknowledgment. Home's newsroom scope and `assignments_list` (MCP) read the
  same model.
- **Forward planning** (`event-plans`, Calendar `?plan=`,
  [docs/newsroom-coordination.md](../../docs/newsroom-coordination.md)): a plan
  points at a published `events` row (one plan per event, nothing copied) or
  holds a private event's own title and time. Never put a private event in
  `events`. Moves and cancellations are flagged from `seenStartAt` and
  `seenStatus`, and appointments are never moved automatically. Editors plan;
  a plan's lead may edit only notes and outputs. Calendar feeds
  (`calendar-feeds`) store only token hashes, read as their owner, and carry
  titles and times only.
- **Collection shell:** the list keeps the global sidebar; an open Collection
  (`?collection=`, `&tab=`, `&interview=`) gets the rail plus flat project
  switcher at ≥1280px (340px total), otherwise Switch collection opens the same
  content in a Sheet. `CollectionsWorkspaceShell` owns the switcher, preferences
  and guarded history; never a second sidebar provider or folder hierarchy.
  Preserve `exact` when mapping navigation: `/admin/collections/<slug>` is raw
  Payload, not this destination. The exact Next page renders Payload's RootPage
  with the internally registered `/byline-collections` view; keep raw routes intact.
- **Collection saves** are explicit, including brief/interview/public settings.
  Route all moves through the existing dirty guard and shell leave guard. Do not
  treat these like Story autosave. The public projection in
  `newsroom/public-coverage.ts` is allowlisted and published-only; Snapshot v2 delivers it to the public site.
- **People** (`/admin/people`, [docs/people-workspace.md](../../docs/people-workspace.md))
  is editor+ public identity management, always in the normal global sidebar.
  `?person=<id>` selects the full editor; URL views/search and Back/Forward use
  the existing history guard. `/admin/profile` resolves only the account's own
  linked Person and uses the SAME CMS-neutral PersonEditor with server-derived
  capabilities. No account setup, linkage or auth fields belong here. Staff
  edit only their own allowed public fields; raw People administration is admin-only.
  Explicit Save requires a revision and compares under a PostgreSQL row lock
  in the same Payload transaction; stale edits return 409. Retirement is Alumni,
  not deletion; the delete hook protects Stories, trash, versions and plans.
  Reader presentation/CSS is shared with Astro in `@byline/ui/contributor-profile`.
  Story guest quick-create uses the same People creation contract. Sign-in accounts
  are managed under People → Access. See `docs/newsroom-ux.md` for field ownership.
- **Media** (`/admin/media`, [docs/media-workspace.md](../../docs/media-workspace.md))
  is Library (Payload Media + Payload-native folders) and Work (the shared
  production desk), kept apart. The wide Media workspace is the rail plus
  `MediaNavigator` (≥1024px); the asset inspector is a page-level resizable
  panel (≥1440px) or a Sheet, never a second sidebar. `sidebar-11`'s tree
  shows Payload folders only, never files; Library scopes and Work views are
  menu items, never fake folders. Folders are logical (never storage paths);
  Byline adds no folder schema. Grid previews are the private `library` image
  size, never originals, and never publication renditions. The address is
  Media's state (`?folder=`, `?source=`, `?view=work&scope=`, `?asset=`), moved
  with `history.pushState` so the shell isn't re-rendered.
- **Publication media** ([docs/publication-media.md](../../docs/publication-media.md)):
  `artDirection` is editorial intent only (no URLs/renditions), written through
  `/api/byline/media/:id/art-direction`; Payload's native focal point stays
  off. Only source/focal/crop changes move `publicationRevision`. Preparation
  is the `prepare-publication-media` task on the `media` queue (worker:
  `jobs:media`), never a Next request; promotion is conditional on the
  revision. Decide readiness with `publicationMediaReadiness` /
  `publication-media/readiness.ts`, never `status === "ready"`. Prepared files
  live only in `BYLINE_PUBLICATION_MEDIA_DIR` (content-addressed, never
  overwritten, never eagerly deleted); the build reads them only through
  `/api/byline/build/media/:sha256` with `BYLINE_BUILD_TOKEN`. Recipe numbers
  live in `recipe.ts`; changing one bumps `PUBLICATION_MEDIA_RECIPE_VERSION`.
- **Live Preview** (`src/preview`): Payload owns
  the toolbar, transport and live updates; Byline owns the `/preview/story` page and
  the Preview button (`useLivePreviewContext`), which always opens a popup window and
  never Payload's side-by-side pane (`useStoryPreview` switches the pane off). Configured once on `stories` with a static URL, never a
  function. Never add a second iframe, device/zoom/popup control, `message`
  listener, editable Story copy, preview-only renderer or autosave clock. Keep
  `useLivePreview`'s `initialData` and `requestHandler` referentially stable. The
  page renders the shared `StoryArticle`; SEO and runtime slots stay out.
- **Leave through the shell.** Payload disables its leave prompt for
  autosaving documents. Shell links use `ShellLink`/`useShellNavigation()`,
  which wait for the Story screen's own autosave (reported by `useLeaveGuard`)
  or ask. Explicit-save Collection edits ask through the same shell's guard.
  Never `window.location.assign` to another Byline screen, and never a
  second save path.
- **Navigation** lists a destination (`src/domain/navigation.ts`) only once its
  Byline screen exists; never a generic Payload collection. Raw collections are
  reached by administrators from *System administration* in the account menu,
  which opens on Site (`/admin/site`) with Raw records (`/admin/system`) as its
  other tab.
- **Create** goes through `useBylineCreate().openCreate(kind)`; the shared
  dialogs are mounted once in `src/ui/shell/create.tsx`. A new kind joins
  `CREATE_ACTIONS` and gets its dialog there when its flow exists; no
  placeholder entries, no second creation form, never Payload's create route.
- **Search** is the shared `HomeCommands` palette in `src/ui/shell/search.tsx`
  (⌘K everywhere). Screens that show a story in place register
  `setStoryOpener`.
- **shadcn components** are added to `packages/newsroom-ui` only; never copy them into `apps/newsroom`.
- **Nova inside Payload:** Byline stylesheets live in `src/ui/*.css` (the only
  files `postcss/byline-ui.cjs` compiles and scopes). The Story screen sits
  inside Payload's `<form>`: give every button `type="button"`, stop Enter in
  one-line inputs, and keep the root's submit guard (`keepSubmitsInByline`):
  shared dialogs have their own `<form>` in portals, and React would bubble
  their submit into Payload's form and save the story.
- **Shared screens, local adapters.** Screens come from `@byline/newsroom-screens`
  unchanged; the newsroom supplies fetchers (`src/ui/home/payload-fetchers.ts`)
  over `/api/byline/*` (`src/newsroom/endpoints.ts`). Do not fork a screen to
  fit Payload: map Payload records to the screen contract in
  `src/newsroom/screen-models.ts`. Document remaining unsupported capabilities in
  `docs/newsroom-ux.md`.
- **Sizes:** Payload's root font is not 16px; `postcss/byline-ui.cjs` compiles
  Nova's rem to px. Use the design system's classes, never hand-tuned sizes.
  Inline CSS variables escape that compile: give them in px (`BylineShell`).
- **No Preflight:** the `hidden` attribute does not beat a display class inside
  `.byline-ui-root`; hide with the `hidden` class.
- **Custom root views** (`admin.components.views`) render without Payload's
  template; wrap them in `DefaultTemplate` so they get the shell.
- **Byline screens own their routes** (`/admin/stories`); raw collection links
  stay in administrator fallback navigation, with Story-route access as above.
  Wrap a screen's client root in
  `AdminRoot toaster={false}` (the scoped Nova styles; the shell owns the toaster).
- **Complete reads:** Payload applies `limit` even with `pagination: false`. A
  read that must be complete (a collection, people, a story's work) passes
  `pagination: false` and no `limit`.
- **Unpublished rewrites** belong to a story's managers: participants read the
  published story, and a pending draft never makes a published story read as
  unpublished (`storiesWithExtras`).
- **Reader UI state** (saved views) is Payload Preferences via
  `usePreferences()`, behind a versioned key and normalized on read. Never a
  Users field, a collection or a Byline endpoint.
- **Writers never get** HTML, CSS, colors, fonts, alignment or layout controls.
  `@byline/editor`'s `proseFeatures()` (re-used by `src/editor/prose.ts`) is the
  whole prose surface.
- **The article editor** ([docs/article-editor.md](../../docs/article-editor.md)):
  the story body is Payload's Lexical field with `BlocksFeature`, built by
  `@byline/editor`; the semantic `byline-v1` contract is `@byline/article-body`;
  the public look is `@byline/ui`. One registry (`ARTICLE_BLOCKS`), one Lexical
  state: block editors write the Lexical node (`node.setFields`), never a
  parallel model, an endpoint or a save button. Share the article's CSS and
  primitives with the public page; keep editor controls in `@byline/editor`
  (`canvas.css`); never add `isEditing` branches to `@byline/ui`. Never store a
  credit in a block (Media owns it), never import Payload private paths, Views or
  JSX converters, never feed Lexical JSON to Astro, never add a Scrollytelling
  block, never send `legacy-html` through the normalizer. The Media picker is
  Byline's, never Payload's.
- **Reporting** ([docs/reporting.md](../../docs/reporting.md)) lives inside the
  Story. Route captures with `routeCapture()` and resolve context with
  `resolveCaptureContext()` (never in components); no polymorphic materials
  table, the feed is a read model. Reporting collections are never public and
  never in `public/tracking.ts`. Confidential material is visible only to its
  creator, the Story's assigned editor and administrators
  (`access/reporting-context.ts`). Ground rules are snapshots; verification is
  explicit; off-the-record words are never inserted without an editor's audited
  override. Transcription runs on the `reporting` queue behind the provider
  boundary; Byline owns the transcript format.
- **Field Mode** ([docs/field-mode.md](../../docs/field-mode.md)) is `/admin/field`
  without the desktop template; keep its bundle free of the editor, Front Page
  and Distribution. Every capture goes through the IndexedDB outbox with a
  client key; never report "Posted" before the server says published. A live
  outbox item freezes the reporter's `delivery` (`publish` | `desk`) and the server
  re-decides at send time (`canPublishLiveNow`); never infer it from permission.
  The Story-level live grant (`livePublishers`, `access/live-context.ts`) covers
  live updates only.
- **Live coverage** ([docs/live-coverage.md](../../docs/live-coverage.md)) is a
  mode of the one Story, never a tab, collection or second Story. Story mode
  (Standard | Live) and coverage state (Not started | Live now | Ended) are separate
  and live on `story-plans.liveCoverage`, **not** the versioned Story, so going live
  never publishes unpublished article copy. Transitions are `domain/live-coverage.ts`,
  editor-only through `changeLiveCoverage`; "may this go public now" is the one
  `publishBlock`/`canPublishLiveNow` rule shared by Write, Field and the
  `live-updates` guard. Write and Field share `src/ui/live`; do not fork the desk.
  Readers' browsers poll `GET /api/byline/live/:id` while coverage is live
  (`newsroom/public-live.ts`): anonymous, published-only, the same projection as
  the snapshot. Its media route serves only files that projection names.
- **Front Page** ([docs/front-page.md](../../docs/front-page.md)) is editorial
  priority, not design: placements (slot id → Story id) through the one
  resolver; revisions are activated only by Publish or the scheduled job, which
  advance the public revision; history is never mutated. The preview is the
  real renderer; keep `front-page/stories.ts` in step with the build's homepage
  pool.
- **Data** ([docs/byline-data.md](../../docs/byline-data.md)) is `/admin/data`:
  Datasets (`data-datasets`, `data-records`) are working data and Projects
  (`data-projects`, Payload drafts) are what readers see. Validate every row
  write against the schema on the server; field keys are permanent and
  removed keys are retired. Advance a dataset's working revision only with
  `advanceWorkingRevision` in the write's own transaction. Publish data only
  through `publishDatasetRelease` (the release fence); never write
  `release`/`workingRevision` any other way, never serve a non-current
  release to the build, never let working rows reach the public projection.
  Fixture presentations exist only with `BYLINE_STORY_PRESENTATION_FIXTURES=1`
  outside production. A Story's `dataProject` block stores only a project ID and
  the story's own heading and description: resolve embeddability only through
  `embeddableDataProjects` (`data/embed.ts`, a published main row that passes
  `projectPublicationIssues`), never a draft; keep a project that published
  Stories embed from being unpublished or deleted (`data/usage.ts`); and keep
  the Data section collected before Story bodies are normalized in
  `collectPublicSnapshot`.
- **Google Analytics** ([docs/google-analytics.md](../../docs/google-analytics.md)) is a
  separate, read-only OAuth grant (never newsroom sign-in, never `analytics.edit`, no hosted-domain
  rule), bound to the starting administrator. Credentials live only in the private
  `analytics-integration` Global as an AES-256-GCM envelope under `BYLINE_INTEGRATIONS_SECRET`
  (never `PAYLOAD_SECRET`); read and write it only through `analytics/connection.ts` after a
  role check. Only `publication.analytics` (Measurement ID, `installTag`, consent mode) is public,
  and only through `publishAnalyticsChoice`, never a raw Publication field. The browser never calls
  Google or names a report: add reports to `analytics/reports.ts` and spell Google names only in
  `analytics/model.ts`. Map Google rows to Stories only with `content-map.ts` (one row, one record).
  Keep the Story endpoint on the Story's own visibility; the desk is editors+.
- `src/payload-types.ts` is this app's internal type file. It must never become
  the public site's content contract.

## Commands

```sh
docker compose -f apps/newsroom/docker-compose.yml up -d   # or any local PostgreSQL
cp apps/newsroom/.env.example apps/newsroom/.env
npm run dev:newsroom                                       # http://localhost:3010/admin
npm run typecheck:newsroom && npm run test:newsroom
npm run test:newsroom:integration                          # real PostgreSQL, throwaway DB
npm run generate:types --workspace @byline/newsroom        # after any field change
npm run generate:importmap --workspace @byline/newsroom    # after adding admin components
npm run migrate:create --workspace @byline/newsroom -- <name>
npm run migrate:check --workspace @byline/newsroom         # against an EMPTY database
npm run jobs:reporting --workspace @byline/newsroom        # transcription worker (optional provider)
```

Payload 3.92 needs Node ^22.23.4 or ≥24.22.1.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
