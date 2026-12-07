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
| The newsroom's decision about an event | `event-plans` (private) | Cover or not, lead, outputs. Points at an `events` row, or holds a private event's own title and time. |
| A person's calendar subscription | `calendar-feeds` (private) | One hashed, revocable token per account. |
| An editorial or planning meeting | `meetings` (private) | Time, series, attendees, notes, append-only decisions. Its agenda is read live; action items are `tasks` with `meeting` set. |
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

### Phase 1 — Assignments and newsroom tasks

Assignments read model, screen and navigation; standalone tasks;
acknowledgment and blocked state; task assignment notifications; Home newsroom
block and attention consolidation; MCP `assignments_list`. (Built.)

### Phase 2 — Forward planning, coverage and Calendar

Phase 2a (built) covers event plans, Calendar layers, Coming up and private
feeds. Phase 2b covers Google Workspace calendar sync.

**Event plans** (`event-plans`, private) record the newsroom's decision about a
real-world event. The slug is not `coverage-plans`, so it is never confused
with the public coverage pages that Collections own (`collections.publicPresentation`).

- **One authority per fact.** A plan either points at a published school
  event (`events`, one plan per event) or carries its own title and time for a
  private event (a closed scrimmage, a board work session). A linked plan
  copies nothing from its event: title, time, place and status are read from
  the event every time. Private events never enter `events`, so no public
  projection can carry them; the public snapshot test seeds a private plan as
  a sentinel.
- **Decision** is `undecided`, `cover` or `skip`, with a **lead** (an account).
- **Outputs** are an array of preview, live, photos, video, recap, social,
  newsletter or other. Each may point at the Story that fulfils it. Production
  and distribution work is reached through that Story, never copied.
- **Who may do what.** Everyone in the newsroom reads plans. Editors create,
  decide, assign and delete. A plan's lead may change its notes and outputs.
  Writes go through `/api/byline/event-plans/*` under a row lock with
  `expectedUpdatedAt` (409 when stale).
- **Moves and cancellations.** A plan remembers the event's start and status
  when it was linked (`seenStartAt`, `seenStatus`). When the event moves or is
  cancelled, the plan is flagged until an editor acknowledges it ("Got it").
  The sheet lists exact appointments on the plan's output stories that fall
  on the old day, so an editor can move or cancel them. Nothing is changed
  automatically.

**Calendar layers.** The schedule feed (`/api/byline/schedule`) adds
`plannedEvents` and `distribution`. The shared Calendar adds three toggles:

- *School events*: published events with no plan.
- *Coverage plans*: any event with a plan, titled by decision; cancelled
  events and decided skips read as closed.
- *Distribution*: scheduled, or else planned, destination work on stories the
  reader can open.

"My schedule" narrows coverage to its lead and distribution to its owner.
Clicking a school event or plan opens it at `?plan=event-<id>|plan-<id>|new`
in a sheet. Story dates keep opening Story Peek.

**Coming up.** Above the Calendar, a panel lists the next 21 days of events:
changed plans first, then events needing a decision, then the rest, with
counts. Editors also get **Add private event**.

**Private calendar feeds.** **Subscribe** makes a revocable per-person
iCalendar address (`/api/byline/ical/<token>`).

- Only a SHA-256 of the token is stored, and the address is shown once.
- Making a new address stops the old one at once. Turning it off stops all of
  them.
- The feed is read as its owner, so it only holds what they could see in
  Byline, and only while their account is enabled.
- It covers exact appointments and interviews, open task and media due dates,
  deadlines of stories they write or edit, and events they lead coverage of.
  The window is 30 days back to 180 ahead.
- It holds titles and times only: no notes, locations, people or links.

**Phase 2b — Google Workspace calendars** (next): read-only sync into a
private `calendar-sources` + `external-events` pair keyed by `(source,
iCalUID, recurrenceId)`.

- Each source shows its sync status and last error.
- Cancellations become `cancelled`, never deletions.
- Recurring instances are expanded for a bounded window.
- Credentials follow the Analytics pattern: an encrypted integration Global
  and a separate grant.
- Synced events appear as their own Calendar layer and can be planned like a
  private event.

### Phase 3 — Projects and editorial meetings

Both halves are built: 3a is the Projects label, the `operations` type,
milestones, decisions and Activity; 3b is meetings.

- Collections are labelled **Projects** in the newsroom (navigation, Create,
  copy, Payload's admin labels). The `collections` slug, `/admin/collections`,
  API paths, public coverage and `/coverage/` stay. Collection types gain
  `operations` (labelled Operations) for non-editorial work (recruitment,
  equipment, newsletter launch).
- Projects gain **milestones** (an array on the Collection: label, date-only
  day, done; the server stamps who reached it and when) and **decisions** (an
  append-only array: text, decided by, when, all server-set). Both change only
  through locked endpoints that rewrite the list from the stored row; the
  Collection hook refuses edits, removals or reordering of earlier decisions
  from any path. The Activity tab is derived from the Project's tasks,
  milestones and decisions plus readable member stories' Story activity.
  `milestonesDue` (`src/projects/records.ts`) is the read the meeting agenda
  and Home use.
- **Meetings** (`meetings`, private; `src/collections/Meetings.ts`,
  `src/meetings/`): start and end, a series key (a slug such as
  `weekly-budget`), location, status (scheduled, held, cancelled), attendees,
  notes and an append-only decision log that uses the same hook as Projects.
  Editors schedule, change and remove meetings; attendees keep the notes,
  record decisions and add action items; everyone signed in can read them.
  Saving from a stale copy is a 409, never an overwrite.
- The **agenda** is a read model, never stored, built as the reader for the
  meeting's day and the two weeks after: open pitches, events needing a
  coverage decision or changed since planning, overdue and blocked
  assignments, Project milestones due, and open action items from earlier
  meetings in the same series (carried forward). Each section fails on its
  own, so one broken read never blanks the agenda.
- **Action items** are ordinary tasks with `meeting` set (fixed at creation),
  so they show up in Assignments and Home with no copies. Staff take them for
  themselves only; editors assign anyone. Removing a meeting keeps its action
  items as newsroom tasks.
- Meetings live on the **Calendar** as their own layer (`?meeting=ID` opens the
  meeting sheet, `?meeting=new` schedules one). "Schedule next week" copies a
  meeting a week later in the same series. A person's private calendar feed
  includes the meetings they attend, titles and times only.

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
- Calendar feed tokens are stored only as hashes; a feed is read as its owner
  and carries titles and times only.
- Private event details, meeting notes, availability, acknowledgment and
  blocked reasons are newsroom-only and are not sent to MCP clients beyond
  what the same user could read in the newsroom.
- MCP tools reuse the read models and domain operations, with the same
  `overrideAccess: false` reads.
