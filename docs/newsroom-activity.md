# Newsroom activity, contributions and attribution

Byline keeps one record of who did what in the newsroom, and through what. The same record drives:

- the **Activity** card on Home;
- the **Activity** workspace (`/admin/activity`);
- a Story's activity and version history;
- a Project's activity;
- comments and reviews;
- read-only **staff profiles** (`/admin/staff/:id`), with a contribution calendar.

All of it is internal. None of it reaches the public site, the public snapshot or public article metadata.

## Read model

There are two sources, merged newest first by `apps/newsroom/src/activity/feed.ts`:

1. **The activity log**, the `story-activity` collection. The slug predates activity outside stories and is kept, as `collections` is kept for Projects. A row names an `action` from the catalogue and the record it is about:
   - a `story`, a `project`, or neither;
   - `recordId` or `recordKey`, plus a `subject` kind where the action alone doesn't say what the record is;
   - its `actor`, and the attribution fields (see [Attribution](#attribution)).

   Native rows are written only by `recordActivity` (`apps/newsroom/src/newsroom/story-activity.ts`) and are never edited. Reviewed historical evidence has separate provenance and enters only through the [offline archive importer](#historical-wordpress-archive).
2. **Story versions.** A Story's saved drafts are its edit history, and they are read in place as `story-edited`. They are never copied into the log.
   - Every version is stamped with `versionActor`, `versionOrigin` and `versionApplication` when it is saved.
   - Restored versions, Byline's own saves and the version saved with a new Story (its creation, which the log already records) are left out.
   - Payload's autosaves are how the Story editor saves, so its autosave versions count as edits. A run of them by one person reads as one line ("made 6 edits to *Budget vote*").

Both sources are read as the viewer (`overrideAccess: false`), so Payload's collection access decides what is in a page. Two extra steps follow:

- Confidential reporting material is checked again against the material itself (see [Privacy](#privacy-and-access)).
- Anything that refers to a record the viewer can't read is dropped.

**Pagination.** Pages use a cursor over `(time, source, id)`. Log rows rank above versions at the same instant, and ties fall back to id. A page never repeats or skips an entry, whatever the filters.
- A request reads at most four bounded batches, refilling as filtered rows drop out.
- References are hydrated in one query per kind: stories, people, projects, media, polls, data projects and tasks. There are no per-row reads.
- A cursor that no longer decodes returns a 400 that the UI shows as "That page of activity is no longer available".

**Endpoints.** All are signed-in only and are read as the viewer.

| Endpoint | Returns |
| --- | --- |
| `GET /api/byline/activity` | A page of the feed. Query parameters: `limit` (≤ 50), `cursor`, `person`, `category`, `story`, `project`, `from`/`to` (YYYY-MM-DD, newsroom time zone), `scope=mine`. |
| `GET /api/byline/activity/filters` | The people and projects the viewer may filter by, drawn from what they can read. |
| `GET /api/byline/staff/:id` | A staff profile (optional `year=YYYY` for the contribution calendar) ([Staff profiles](#staff-profiles)). |
| `GET /api/byline/stories/:id/activity` | One Story's activity (403 when the viewer isn't part of the Story). |

Project activity comes with the Project workspace payload. Story activity comes with the Story workspace payload.

## Event coverage

`apps/newsroom/src/activity/catalog.ts` is the single list of actions. For each action it records:
- its category;
- a short summary (what the Story workspace has always shown);
- a sentence that follows the actor's name ("Gibson Bell submitted *Budget vote* for review");
- a plural for bursts, where one makes sense.

The feed groups a burst of the same action on the same subject by the same person into one line ("made 6 edits to *Budget vote*").

| Category | Actions |
| --- | --- |
| Writing and editing | Story created, edited (versions), stage changed, editor changed, byline changed, version restored, public URL changed |
| Writing together | Changes suggested, accepted, turned down; versions named; alternative drafts started, proposed, merged. Never the words |
| Review and comments | Submitted, resubmitted, claimed, changes requested, step approved, approved, approval made stale, reassigned, overridden, routing failed, withdrawn, comment added |
| Publishing | Scheduled, rescheduled, cancelled, published, unpublished; corrections added, edited, removed; placed on the front page; live updates and live coverage; distribution assigned, ready, posted, failed, skipped |
| Reporting | Sources and appointments; recordings, files and transcripts; quotes verified; off-the-record overrides; material made confidential or shared |
| Media | Photos and files uploaded, details updated; production assignments added and changed |
| Projects | Project created; tasks added, completed, reopened, assigned (on a Story or a Project); milestones reached; decisions recorded |
| Data | Polls created and published; data projects created and published |

Not recorded:
- Reading and viewing, sign-ins and presence.
- A log row for each Story save. Edits are read from the Story's versions instead.
- Meetings, equipment, contacts and form responses. They have their own records and access rules, so they stay out of a shared feed.
- Anything during a legacy import (`bylineImport`).

## Attribution

Every log row and Story version records an **origin**:

- **direct**: a signed-in person, in Byline.
- **integration**: a signed-in person, through a connected MCP application. The row also keeps the application's identity: `application.clientId`, `name`, and `icon` (`chatgpt`, `claude` or `generic`). Names are capped at 100 characters.
- **system**: Byline itself, for example a scheduled publication. The `actor` is empty. `onBehalfOf` names whoever scheduled it, when someone did; that person is never the actor.
- **unknown**: rows written before attribution existed. They have no origin, and we don't guess one (see [Migration](#migration)).

The person is always the actor. An application is never an author, a staff account or a byline. The UI (`packages/newsroom-ui/src/components/attribution.tsx`) shows attribution like a co-authored commit:

- The person's picture, or their initials when there is none. Hovering or focusing names them, and the avatar links to their staff profile.
- When they worked through an app, the app's mark overlaps the person's avatar. It is a button, so hover, keyboard focus and a tap all show "Performed via ChatGPT" and a sentence explaining it.
- Byline's own work shows a Byline mark: "Byline, on a schedule Gibson Bell set".
- There are no AI badges or sparkles. ChatGPT and Claude use their own marks, and anything else uses a generic plug icon.

Attribution appears on Home, in the Activity workspace, on staff profiles, in Story activity, in Story version history, in Project activity, and on Story comments and review discussion.

### How an application is identified

Only the MCP transport (`apps/newsroom/src/mcp/http.ts`) marks a request as an integration request:

1. The bearer token is verified, and the grant's account must still be active.
2. The grant's **registered client** (`auth.client.id`, stored with the grant when it was issued) is looked up in the operator's configuration (`BYLINE_MCP_CLIENTS`, `BYLINE_MCP_CHATGPT`). A grant whose client is no longer configured is rejected.
3. That configured client becomes the identity:
   - the operator's `icon` wins when set;
   - otherwise the ChatGPT client (registered by its metadata document) is ChatGPT;
   - otherwise a client whose redirect URIs are all on Claude's hosts is Claude;
   - anything else is generic.
4. `actThroughApplication` puts the identity in `req.context`. Each MCP tool call gets its own Payload request that carries it. Hooks read it with `attributionFor(req)` when they write.

The identity is copied onto each row when it is written, so it survives the app being disconnected, its grant revoked, or the client being removed.

## Trust model

- **Attribution is decided on the server, from the authenticated grant.** Tool arguments, the client name a client announces in `initialize`, user agents and other request headers are never read for attribution. The integration tests cover a registered "Ops tool" client that calls itself "ChatGPT" in its client info and headers; it is still shown as "Ops tool" with the generic mark.
- **It is not proof of the calling service.** For a public OAuth client, the registered client identifies *which connection the person authorised*, not cryptographically *which service made the call*. The UI says "Performed via ChatGPT", and the docs and code never claim more than that.
- **Stored fields are read-only.** `origin`, `application` and the `version*` stamps have `create`/`update` access of `false`, so no API caller can set or forge them. Only hooks write them, with `overrideAccess`.
- **Activity is transactional.** `recordActivity` writes in the same request and transaction as the change it describes. If a write fails or rolls back, no activity is left behind.
- **No duplicates on retry.** An MCP mutation that is retried with the same idempotency key replays its stored receipt (`apps/newsroom/src/mcp/mutations.ts`) without running again, so it records nothing twice.
- **No secrets.** Activity never stores OAuth credentials, grant ids, token hashes, request payloads, prompts or conversations: only the action, the record, the person and the bounded application identity.

## System actions

Payload's `schedulePublish` job runs `payload.update` as the person who scheduled it. Byline treats that as its own work:
- `detectScheduledJob` finds the job that is processing for that Story in `payload-jobs`;
- the write is marked `system`, with `onBehalfOf` set to the scheduler;
- the publication reads as "Byline published *Budget vote*", with "on a schedule Gibson Bell set" on hover.

**Known limitation.** While a scheduled job for a Story is processing (a moment), a manual publish of the *same* Story in another request would also be attributed to Byline.

## Privacy and access

Who reads a log row follows the record it is about. The rules are in `apps/newsroom/src/collections/StoryActivity.ts`:

- **A Story's events.** Readable by the Story's managers (admins, editors in scope, assigned editors and writers). A participant who only has assigned work on a Story sees just their own actions on it, never its audit trail.
- **A Project's tasks.** Readable by its lead, members and editors.
- **A Project's creation, milestones and decisions; media; data projects.** Readable by every account, because those records are readable by every account.
- **Polls.** Readable by those who manage polls.

The feed then checks **reporting material** again, as the viewer:
- An event about a confidential note or file appears only for someone who can read that material, such as its writer or an admin.
- An unassigned editor sees neither the event nor a count of it.

**Profiles, filters and counts follow the same rules:**
- Filter options list only people and projects the viewer can already see.
- A profile's calendar and totals count only what the viewer could read in the feed.
- Reporting actions never count as contributions.
- An outsider sees zero, not a hidden total.

**Kept out of public output.** None of this goes into public snapshots or article metadata. `collectPublicSnapshot` projects stories through an explicit allowlist, and `public-snapshot.test.ts` publishes a Story through an app and checks that the app's name, client id and the version stamps are absent.

## Home

Home's right column has an **Activity** card:
- the 10 most recent entries the viewer may see, respecting Home's **My work / Newsroom** scope;
- loading, empty and error states;
- a refresh every two minutes and when the window regains focus (TanStack Query);
- a **View all activity** link.

The Audience card removed in PR #412 stays removed.

## Activity workspace

`/admin/activity`, also reached from the navigation (shortcut <kbd>G</kbd> <kbd>V</kbd>) and from Home.
- Filters: person, category, Story (searched), Project, a date range, and **My work** or **Newsroom**. They live in the address, so a filtered view can be linked and Back works.
- Entries are grouped by day under sticky headings, in plain sentences, with relative times; the exact time shows on hover or focus.
- **Show older activity** loads the next page.
- Below 760px the filters open in a drawer.

There are no likes, followers, mentions or messages.

## Staff profiles

`/admin/staff/:id` is read-only and open to any signed-in staff member. It shows:

- **Identity.** Name, role and presence (active, away or offline). Presence is hidden for disabled accounts.
- **Contribution calendar.** A rolling year or a selected calendar year by day, shaded by the number of distinct things the person worked on that day.
  - One per category, day and record: twelve saves of one Story is one contribution.
  - Media uploads count once per day.
  - Categories are totalled beneath the calendar.
  - The calendar is a keyboard grid: one tab stop, then arrow keys.
- **Recent activity.** The feed filtered to that person.
- **Published bylines.** Published Stories whose public byline is the person linked to the account, with a link to the public author page when there is one.
  - Bylines are a public credit and are kept separate from internal actions: an editor who published a Story isn't listed as its author, and a byline doesn't count as activity.

There are no leaderboards, scores, ranks or streaks. The calendar answers "what has this person been working on", not "who did the most".

## Migration

`20261208_022329_newsroom_activity`:

- **Generalises the log.**
  - `story` becomes optional.
  - Adds `project`, `recordKey`, `subject`, `onBehalfOf`, `origin` and `application_*`.
  - Adds the new actions and indexes on `(actor, created_at)`, `(project, created_at)` and `(story, created_at)`.
- **Stamps Story versions.** Adds `versionOrigin` and `versionApplication` to Story versions.
- **Backfills Project history** from the records themselves:
  - Project creation, from each Project's creator. Legacy imports are skipped.
  - Tasks added, from each task's creator.
  - Tasks completed, with **no actor**, because completion never recorded who completed it.
  - Milestones reached and decisions recorded, from their stored people and dates.

Backfilled rows have **no origin**: they read as "unknown" and show the person with no app. Existing Story activity rows are left as they were: their actors are real, and their origin is unknown.

Nothing is backfilled with a guessed app, person or time.

`down` removes rows with no Story and rows with the new actions before restoring the old shape.

## Adding an activity

1. Add the action to `catalog.ts`, with its category, summary and sentence.
2. Call `recordActivity(req, …)` from the hook or server function that makes the change, using that request's `req`, so it shares the transaction and attribution.
3. If the action reads something new, extend the read rule in `StoryActivity.ts` and the hydration in `feed.ts`.
4. Generate a migration, since the action list is a Postgres enum.
5. Add a case to `tests/integration/activity.test.ts`.

## Historical WordPress archive

Historical editorial evidence can be added to the **same** private activity log
without creating fake Story versions, changing Story content, changing a public
byline or publishing anything. The original time is stored in `createdAt` for
the existing cursor, date filters and contribution calendar; `historicalImportedAt`
and `updatedAt` record the import time. A globally unique
`historicalKey` (`source:kind:recordId`) preserves source identity;
`historicalBatch` supports selective rollback. The UI labels archived rows with
the original installation and evidence type. The same Story access and
viewer-scoped contribution tally apply as for native activity.

The offline operator command (`history:activity`) accepts a **reviewed**
manifest, not a WordPress XML/SQL dump. Never execute unknown SQL against the
production database. Extract the necessary metadata separately, and never
commit private export data, content, names or password hashes to Git.

Example (synthetic IDs and names):

```json
{
  "format": "byline-historical-activity/v1",
  "batch": "wordpress-history-2026",
  "before": "2026-11-08T00:00:00Z",
  "records": [
    {
      "source": "ionos_wp",
      "kind": "revision",
      "sourceRecordId": 42,
      "storyLegacyId": 14,
      "occurredAt": "2026-04-03T15:30:00Z",
      "actor": { "sourceUserId": 7, "name": "Example Writer" }
    }
  ]
}
```

- `storyLegacyId` is the **canonical self-hosted WP post ID** already preserved
  on the native Story as `legacyWordPressId`. For an older installation,
  review and reconcile the old parent ID to this canonical ID first. The
  importer only accepts a unique, non-trashed match; never use headline
  guesses or assign native numeric IDs directly.
- `actor` is the recorded source account ID and reviewed account name. Exact,
  unique current account names are required; IDs are not reused across
  installations. Disabled historic accounts can still be attributed. For an
  ambiguous identity, stop and resolve it outside the importer.
- `kind: "activity"` accepts allowlisted original `bell_wp` event
  names as `originalAction`. Creation and publication events **must** have
  `actor: null` because the old logger stored the Story author, not necessarily
  the person performing the action. Unknown actors are shown without an
  individual contribution. System website builds are not importable.
- `kind: "revision"` is a recovered WordPress revision, not a native version.
  Review autosaves, duplicates, migration windows and unmatched/trashed
  stories first. The revision author is the recorded account, not proof of
  who physically typed the change.
- `kind: "attachment"` requires `mediaLegacyId` (canonical self-hosted WP ID),
  a resolved actor and `verifiedFileAndUploader: true`: verify both the actual
  binary/file identity and the original uploader. A migrated WP author field
  or matching filename is not enough. Do not count design assets as reporting.
- The cutover instant (`before`) is mandatory: every original event must
  predate native activity. Use source GMT dates, never a guessed local time.
  Retain excluded/orphaned records privately outside Byline.
- Public bylines are credit, not activity. Do not manufacture edits,
  publication actions or upload activity from bylines or last-modified dates.

After applying the committed schema migration, take a database backup and copy
the private manifest into the newsroom container (or mount it read-only). The
command defaults to dry-run, prints each resolution to standard output, and
will not persist anything if any source key/identity/record is blocked.

```sh
docker cp /secure/wordpress-history.json byline-newsroom-1:/tmp/wordpress-history.json
docker exec byline-newsroom-1 npm run history:activity --workspace @byline/newsroom -- import /tmp/wordpress-history.json
# Review the keys, targets, people, blocked and duplicate rows, then apply:
docker exec byline-newsroom-1 npm run history:activity --workspace @byline/newsroom -- import /tmp/wordpress-history.json --apply
# Preview a batch rollback; append --apply only when deliberately rolling it back:
docker exec byline-newsroom-1 npm run history:activity --workspace @byline/newsroom -- rollback wordpress-history-2026
docker exec byline-newsroom-1 rm /tmp/wordpress-history.json
```

Import and rollback are transactional and serialized by a database advisory
lock. Re-running an identical import skips already-imported source keys;
a key with different historical evidence blocks the whole batch. Exact
overlaps across installations (same event, actor, record and instant) are
skipped; distinct events in the same source are retained. Rollback removes
only rows carrying that batch's historical key. All imported activity is
restricted to the normal private newsroom read model, not public output.
