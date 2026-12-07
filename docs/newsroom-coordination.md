# Newsroom coordination

Byline should be the one place Weekly Wildcat plans, assigns, reports, reviews,
publishes and runs the newsroom. This document is the architecture for that
initiative and the order it is being built in. It extends
[newsroom-os.md](newsroom-os.md); where they disagree, this one is newer.

The rule that shapes everything here: **one authoritative record for each fact,
shown through as many views as people need.** A new screen is almost always a
read model over records that already exist, and a change made there goes
through the same domain operation the record's own screen uses.

## What other newsrooms taught us

We looked at AP Playbook (agenda-first planning around news events), Superdesk
Planning (a hard split between an *event* and the *planning item* that covers
it, with coverage slots per output), Kordiam (one assignment list across
stories, tasks and channels, with "undated stories" and capacity), Arc XP
WebSked (story budgets and per-channel planning before publication) and the
Times' planning tools (a daily meeting driven from the budget, decisions made
on the record itself). What we take from them:

- **Events are not plans.** The world schedules a game; the newsroom decides
  whether and how to cover it. One event can have several outputs (preview,
  live updates, photos, recap, newsletter item) without becoming a project.
- **One assignment list.** People should not visit five screens to learn what
  they owe. The list is a projection; each item still lives on its own record.
- **The budget drives the meeting.** Agendas are generated from the live state
  of stories, coverage and commitments, not typed up separately.
- **Channel planning starts before publication.** Distribution work exists as
  soon as a story is likely to need it.

What we deliberately do not take: newsroom-scale resource booking, shift
rostering, capacity scoring and bidirectional calendar sync. Weekly Wildcat is
about fourteen students and a few editors; every feature must make their week
simpler.

## The records, and who owns each fact

| Fact | Authoritative record | Notes |
| --- | --- | --- |
| A piece of journalism and its workflow | `stories` + unversioned `story-plans` | Writer and editor assignment live here (byline contributors, plan `editor`). |
| A to-do | `tasks` | One engine. A task belongs to a Story, a Collection, a Story in a Collection, **or nothing** (a newsroom task). |
| Reporting commitment on one story | `appointments` (and `sources`) | Interviews, shoots, games, meetings tied to a Story. |
| Shared reporting across stories | `collection-interviews` | One interview, many stories. |
| Photo, video, graphic, audio work | `production-assignments` | Status vocabulary stays its own. |
| Editorial review | `review-runs` | Steps, reviewers and decisions. Never a task. |
| Channel work (Instagram, newsletter, TVs…) | `distribution-items` | Created by policy on first publication, or added by hand. |
| A project or ongoing coverage | `collections` | Newsroom name becomes **Projects**; slug, URLs and public coverage stay. |
| A real-world school event | `events` (public dataset) | Public: anything stored here can reach readers. |
| Operational role ("Sports Editor") | `newsroom-roles` + `role-assignments` | Grants no permission. Security role stays `users.role`. |
| Reader-side preferences | Payload Preferences | Saved views, scope choices. Never a collection. |

Each domain keeps its own status vocabulary (docs/newsroom-os.md). Read models
*map* those vocabularies to a shared one for sorting and filtering; they never
write it back.

## Assignments (built in this phase)

`/admin/assignments` is one list over every piece of assigned work the reader
may see. It is a read model (`src/assignments/`), not a collection.

**Kinds and sources.** Story (writer/editor), Task, Reporting (story
appointments and Collection interviews), Media (production assignments),
Review (an active review step), Distribution. Each row keeps its record's own
status label; the read model adds a normalized **state** used only for views
and ordering:

| State | Meaning | Examples |
| --- | --- | --- |
| `todo` | Not started | Task open, media needed/assigned, appointment planned, distribution planned |
| `in-progress` | Being worked | Media in progress, distribution draft, story reporting/drafting |
| `blocked` | Waiting on something outside the assignee's control | Any record with a `blockedReason` |
| `awaiting-review` | The assignee is done; someone else decides | Media uploaded, story in review, distribution ready but unapproved |
| `done` | Finished | Task completed, media selected/done, appointment completed, distribution posted/skipped |
| `cancelled` | Will not happen | Appointment or interview cancelled, story dropped |

**Built-in views:** My assignments, All, Unassigned, Overdue, Due this week,
Blocked, Awaiting review, Completed. Filters: person, kind, project, section and
search; grouping by due date, person, project, section or kind. Views and
filters live in the URL; the reader's last view is a Payload Preference.

**Visibility.** Every source is read as the signed-in user with
`overrideAccess: false`, so a reporter sees what Story Work access already
lets them see (their stories' work and work assigned to them) and editors see
the newsroom. Nothing is read with administrator access and filtered
afterwards. Private notes, source contacts and confidential reporting are never
read by this model.

**Mutations route through each record's own operation.** Completing a task is
the task update; assigning media is the production update with its field rules;
acknowledging writes the record's own `acknowledgedBy`. Bulk actions are a loop
over the same per-item operation, each with its own access check and result, so
a partial failure is reported per item and never half-applied silently.

**Acknowledgment** is a fact on the record: `acknowledgedBy` (users) on tasks,
production assignments and appointments. Only an assignee can add or remove
themselves, and it is pruned when someone stops being an assignee. An
unacknowledged assignment is a signal, not a gate: nobody is blocked from
working.

**Blocked** is `blockedReason` (short text) on the same three records. Clearing
the text unblocks. It is free text on purpose: "waiting on the athletic
director's reply" is more useful than an enum.

**Standalone newsroom tasks.** A task may have no Story and no Collection
("Reserve the camera bag for Friday", "Update the staff list"). Editors manage
every newsroom task; anyone can create one for themselves, and it stays visible
to its creator and assignees. `tasks.createdBy` records who made it.

**Notifications** stay the one notification system. A new kind,
*Task assignments*, tells someone when another person assigns them a task of
any priority (high-priority tasks keep their own kind).

### Consolidation decisions

- `tasks` stays the single generic work engine. Story checklist items,
  Collection tasks and newsroom tasks are the same record with different
  contexts. Production assignments, appointments and distribution items keep
  their own records because they carry distinct data, lifecycles and access
  (field-level rules for assignees, media attachments, reporting timing, sent
  snapshots). Merging them into tasks would lose that behaviour.
- Story Attention remains the only per-story urgency engine. The Assignments
  model computes per-assignment facts (overdue, due soon, blocked,
  unacknowledged, unassigned); Home combines the two and computes neither
  itself.

## Home

Home has a **Mine** view for everyone and a **Newsroom** view for editors.

Problems found in the audit:

- The loader read tasks, media and appointments only for the signed-in user
  even in Newsroom scope, so "unassigned urgent visual work" could never appear
  (the rows were filtered to the reader's own assignments before the check for
  "no assignee").
- Home computed its own late-story and unassigned-media rules beside Story
  Attention.

Changes:

- Home's newsroom block is computed on the server from the Assignments model:
  counts for unassigned, overdue, blocked and awaiting review, plus the few most
  urgent rows of each, each linking to the matching Assignments view. Staff
  never receive it.
- "Late story" attention on Home reads Story Attention's `deadline-overdue`
  signal instead of re-deriving it.

Planned next: coverage gaps for upcoming school events, active projects, staff
workload and distribution responsibilities in the Newsroom view, each as one
compact, actionable list rather than a card of statistics.

## Roadmap

Each phase is one or more reviewable pull requests. Later phases depend on the
records introduced earlier; nothing here requires a second calendar, a second
task engine or a public table.

### Phase 1 — Assignments and newsroom tasks (this PR)

Assignments read model, screen and navigation; standalone tasks;
acknowledgment and blocked state; task assignment notifications; Home newsroom
block and attention consolidation; MCP `assignments_list`.

### Phase 2 — Forward planning, coverage and Calendar

- **Coverage plans** (`coverage-plans`, private): the newsroom's decision about a
  real-world event. Fields: event reference (public `events` row) *or* a private
  title/time for things that are not public (a closed meeting, a scrimmage);
  decision (`undecided`, `cover`, `skip`); lead; and a list of **outputs**
  (preview, live, photos, recap, newsletter item, video) each optionally linked to
  the Story, production assignment or distribution item that fulfils it. Outputs
  point at records; they never copy them.
- Private newsroom events live on the coverage plan, never in `events`, so the
  public snapshot cannot carry them. The public projection keeps its allowlist.
- Cancellation and rescheduling: when an event is cancelled or moved, its
  coverage plan is flagged and linked appointments are listed for the editor to
  move or cancel (never automatically).
- Calendar gains layers for school events, coverage plans, distribution plans
  and project milestones, with Mine/Newsroom and an agenda view.
- **Google Workspace calendars**: read-only sync into a private
  `calendar-sources` + `external-events` pair keyed by `(source, iCalUID,
  recurrenceId)`; explicit sync status and last error; cancellations become
  `cancelled`, never deletions; recurring instances expanded for a bounded
  window. Credentials follow the Analytics pattern (encrypted integration
  Global, separate grant).
- **Private iCalendar feeds** for each staff member's commitments, behind a
  revocable per-user token, containing titles and times only.

### Phase 3 — Projects and editorial meetings

- Collections are labelled **Projects** in the newsroom (navigation, Create,
  copy). The `collections` slug, `/admin/collections`, public coverage and
  `/coverage/` stay. Collection types gain `operations` for non-editorial work
  (recruitment, equipment, newsletter launch).
- Projects gain **milestones** (an array on the Collection: label, date-only
  day, done) and **decisions** (an append-only array: text, decided by, when),
  plus an Activity tab built from Story activity and task changes.
- **Meetings** (`meetings`, private): date, recurring series key, attendees,
  notes, decisions. The agenda is a read model: open pitches, coverage
  decisions for the next two weeks, overdue and blocked assignments, project
  milestones due. Action items are ordinary tasks with an optional `meeting`
  reference, so they show up in Assignments and Home with no copies.
  Unfinished items carry forward because the next agenda reads them again.

### Phase 4 — Staff coordination and distribution planning

- **Availability**: `staff-availability` (user, date range, note) for known
  conflicts. Advisory in pickers, never a gate, and never attendance tracking.
- **Section and operational responsibilities**: reuse Newsroom Roles; the
  Team screen shows unfilled roles for the active school year.
- **Onboarding/offboarding**: checklists generated as tasks from templates
  (Phase 5), plus the existing school-year rollover.
- **Distribution before publication**: let an editor or story manager add
  distribution items while a story is planned or in progress (the record
  already allows it; the desk gains an "Upcoming" view keyed on planned
  publication). First-publication policy keeps using `missingIntents`, so
  existing items are never duplicated.

### Phase 5 — Recurring work, templates, handbook and operations

- **Templates** generate editable suggestions: a list of tasks (and optionally
  coverage outputs) applied to a Story, Project, coverage plan or meeting.
  Story presets already do this for Stories; templates generalize the same
  shape.
- **Recurring work** (`recurring-work`): a template plus a schedule. A
  scheduled job materializes each occurrence with a deterministic key
  (`<rule>:<occurrence day>`) stored on the generated task, so re-running never
  creates duplicates.
- **Handbook**: a small set of private Markdown pages (policies, style,
  procedures) with editors as authors, searchable from ⌘K. Not a wiki, not a
  document editor.
- **Equipment**: `equipment` (item, tag, condition) and checkouts (who, out,
  due back, returned). Overdue returns appear as assignments. Everything else
  operational (recruitment, fundraising, credentials) is a Project with tasks.

## Navigation

Primary navigation becomes: Home, Stories, **Assignments**, Calendar, Media,
Projects (Collections), Data, Polls; editors additionally see People and the
Publish group. Assignments sits beside Stories because it is the reader's
second daily destination. No new top-level item is added for meetings,
handbook or equipment: they live in Calendar, Projects and Home.

## Privacy rules for everything above

- None of these records enters a public projection or `public/tracking.ts`.
- Private event details, meeting notes, availability, acknowledgment and
  blocked reasons are newsroom-only and are not sent to MCP clients beyond
  what the same user could read in the newsroom.
- MCP tools reuse the read models and domain operations, with the same
  `overrideAccess: false` reads.
