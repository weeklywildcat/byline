# Byline MCP (Payload)

Byline again exposes a remote Model Context Protocol server as part of the
private newsroom. Connections default to **read-only**, covering the daily
desk, calendar, accessible story planning, assignments and staff names.
Trusted clients can request a separately consented write scope for draft and
editorial workspace operations. It is not the retired WordPress MCP server
or a generic Payload API proxy.

Clients connect to `https://<newsroom>/mcp` using OAuth 2.1-style
authorization-code exchange with S256 PKCE. Byline's existing staff sign-in
(including Google sign-in if configured) authenticates the browser. Staff
explicitly approve the requested access scopes, and the **Connected apps** tab of My profile
lists and disconnects their own grants. No service administrator or shared
Payload API key is used.

## Enable the server

Deploy the normal newsroom release, which includes the private PostgreSQL
tables for OAuth and mutation receipts. No extra service or public-site build is required. MCP is disabled by
default. Set the following **server-side** environment variables for the
newsroom web process, then redeploy/restart:

```dotenv
BYLINE_NEWSROOM_URL=https://byline.weeklywildcat.com
BYLINE_MCP_ENABLED=1
BYLINE_MCP_CLIENTS='[{"id":"example-client","name":"Example MCP client","redirectUris":["https://client.example.test/oauth/callback"],"secret":"replace-with-a-random-secret-of-at-least-32-characters"}]'
```

Use the client's actual callback URI, configured in the client and Byline
**exactly** as given by the client. The example address is not a real callback.
Each entry has a unique `id`, display `name`, one or more exact
`redirectUris`, an optional `secret`, and optional capability flags described below. Omit the secret for a registered
public/native client (PKCE is still required); confidential clients must supply
the configured secret. Generate independent random secrets, keep them in the
deployment's secret store, and never commit them or paste them into a chat.
Only HTTPS redirects and explicit HTTP loopback native callbacks are supported.
Dynamic client registration is not supported. ChatGPT can be enabled separately
using its Client ID Metadata Document (CIMD), as described below.
Invalid/missing configuration fails closed.

To enable an agent for writes, add `"allowWrite": true` to that client's
registration, then configure the client to request both scopes
`byline:read byline:write`. Omitting `allowWrite` is read-only even for
editors. Existing read grants are never upgraded by refreshing; users must
approve a new connection. Removing the client's write opt-in denies its
write-enabled grants, and refresh can voluntarily reduce a grant to read-only.

For a trusted newsroom agent that needs full editorial capability, register
the client with these explicit opt-ins:

```json
{
  "id": "example-client",
  "name": "Newsroom agent",
  "redirectUris": ["https://client.example.test/oauth/callback"],
  "allowWrite": true,
  "allowPublish": true,
  "allowReporting": true,
  "allowManage": true,
  "allowPolls": true,
  "allowPollResults": true
}
```

Request `byline:read byline:write byline:publish byline:reporting byline:manage byline:polls byline:poll-results`.
The five elevated scopes are independent; all require read and write.
Choose only what the client needs. Consent identifies each capability.
Existing connections cannot acquire additional scopes through refresh.
A removed client capability invalidates grants that relied on it.
The user's current Payload role and record access always apply.

Use an HTTPS origin (development may use HTTP loopback). The server never
derives the resource/issuer from the request Host header. Reverse proxies
should apply request rate limits to `/mcp/*` and `/mcp`, and **must not log
Authorization headers, cookies, query strings carrying OAuth codes, token
request/response bodies or MCP payloads**. Do not enable the endpoint for
untrusted clients: newsroom planning is private even when no writing is allowed.

## Connect

1. Obtain the client's exact OAuth callback URI and decide whether it is a
   public PKCE client or a confidential client.
2. Register the client in `BYLINE_MCP_CLIENTS` and restart the newsroom.
3. In an MCP client supporting pre-registered OAuth clients, configure the
   HTTPS MCP endpoint `https://byline.weeklywildcat.com/mcp`, client ID and
   confidential client secret (if applicable). The client should discover the
   authorization and token endpoints automatically.
4. Sign in to Byline, review the named client and return address, and choose
   **Allow read access** or, for explicitly requested writing, **Allow read and write access**.
5. Try “What needs attention in the newsroom today?” or “Find the story about
   the school board.”

### Connect ChatGPT without manually registering a client

For a new ChatGPT connection, use the following server-side configuration
instead of registering a static OAuth client:

```dotenv
BYLINE_MCP_ENABLED=1
BYLINE_MCP_CLIENTS=[]
BYLINE_MCP_CHATGPT={}
```

The empty ChatGPT configuration explicitly enables read-only access using
`https://chatgpt.com/oauth/client.json`. To also enable agent edits and poll
authoring/results, for example:

```dotenv
BYLINE_MCP_CHATGPT='{"allowWrite":true,"allowPolls":true,"allowPollResults":true}'
```

The same optional publishing, reporting and management flags as static
clients are available, but leave them off unless needed. The newsroom
advertises CIMD support and the stable issuer. It fetches only the configured
ChatGPT metadata document over HTTPS, with a short bounded cache, no redirects,
and exact validation of the returned client ID and callback URLs. Outbound
HTTPS to `chatgpt.com` is required. No client secret is needed: this is the
public-client PKCE flow, not cryptographic authentication of the ChatGPT service.
If a connection's management page specifies a legacy per-connection document,
set `metadataUrl` to that exact ChatGPT OAuth metadata URL. Arbitrary client
metadata URLs and dynamic registrations are not accepted.

1. In an eligible ChatGPT workspace, add a custom MCP server/plugin using
   `https://byline.weeklywildcat.com/mcp` (or your actual newsroom URL).
2. Select OAuth and Client ID Metadata Document registration if prompted.
3. Sign into Byline and approve only the requested scopes.
4. Try “Show my newsroom dashboard”, “Find the story about the school board”,
   or “Show the aggregate results of the student survey”.

ChatGPT can discover tool descriptors and static UI templates before sign-in,
but cannot invoke a tool successfully without a bearer token. Authenticated
tool discovery reflects the current grant and the user's role; story- or
collection-specific permissions are still checked when invoked. The profile
tool lets supported clients distinguish connected accounts without exposing
account email. The standard `search` and `fetch` tools return citation-ready
newsroom URLs and bounded planning text, not private article drafts or
reporting material. The existing read and write tools remain available.

MCP Apps-compatible clients may render three interactive read-only views:
the filterable newsroom dashboard (`newsroom_today`), expandable plain-text
draft preview (`story_draft_get`, write scope), and filterable aggregate poll
charts (`poll_results_get`, poll-results scope). They render only the
authorized result via the MCP Apps host bridge; they do not make additional
network calls or store data. The existing text and structured results still
work in clients without UI. Suppressed poll answers remain suppressed.

Account plan and workspace restrictions are separate from Byline's MCP server.
This does not create/publish a ChatGPT plugin or enable custom MCP on an
ineligible plan. Follow [OpenAI's authentication documentation](https://developers.openai.com/plugins/build/auth)
for the host setup and perform a live connection smoke test after deploying.

Other standards-compatible clients can use the same endpoint if they support
pre-registered OAuth credentials. For discovery, the resource metadata lives
at `/.well-known/oauth-protected-resource/mcp` and the authorization metadata at
`/.well-known/oauth-authorization-server`.

In Byline, **My profile → Connected apps → Disconnect** revokes the selected
connection immediately. Only its owner can disconnect it. Access tokens last
15 minutes, refresh credentials rotate on each refresh, and the overall
connection expires 30 days after consent. Disabled/deleted accounts and removed
client registrations cannot use their connection while unavailable. Remove an
unused client's registration and do not reuse its ID for a different client.
Turn off `BYLINE_MCP_ENABLED` to disable the entire integration.

For this initial opt-in rollout, configure request rate limits at the ingress.
Refresh rotation rejects a previously used token; it does not yet revoke the
whole connection when replay is detected. Dynamic client registration and
token-family replay detection are follow-up work before broad rollout.

## Read tools (all connections)

| Tool | Data |
| --- | --- |
| `byline_identity` | Account ID, role, timezone and scope |
| `byline_profile` | Stable authenticated profile ID and display name for account selection |
| `search` / `fetch` | Standard citation-ready search and fetch across eight authorized newsroom planning resource types |
| `newsroom_search` | Ranked planning search with resource-kind and last-updated time filters, status/timing metadata and pagination |
| `newsroom_today` | Accessible story planning and own open tasks, appointments and production work |
| `stories_search` | Relevance-ranked search by headline, deck or slug, including unrelated published titles; at most eight results |
| `story_get` | Authorized planning details, tasks, appointment timing, production assignments |
| `staff_list` | Enabled assignment identity names, IDs and roles |
| `stories_list` | Paginated authorized planning, workflow, writer/editor, overdue and text filters |
| `newsroom_schedule` | Appointments, unscheduled work and deadlines in a date range |
| `sections_list` | Story section IDs and names |
| `task_get` | Task, assignees and current revision |
| `appointment_get` | Appointment timing, assignees and current revision |
| `production_get` | Production assignment, status and current revision |
| `tasks_list` / `appointments_list` / `production_list` | Paginated authorized work |
| `assignments_list` / `assignment_get` | Native Assignments views, project/person/section/kind/text filters, pagination, composite assignment IDs, timestamps and action permissions |
| `meetings_list` / `meeting_get` | Date-bounded meetings, live agendas, attendees, action-item tasks, carried-forward work, current revision and decision count |
| `event_plans_list` / `event_plan_get` | Paginated school events/private plans, coverage decision, lead, Project/section, output IDs, event changes and affected appointments (no notes) |
| `collections_list` / `collection_get` | Projects (API collections), filters, membership, milestones and decision count |
| `topics_list` | Search topic IDs for draft tagging |

Tools return bounded structured results with compatibility text. They indicate
limits and incomplete sections rather than claiming a complete census.
Editorial workflow, planned publication, actual scheduled publication and
appointment windows remain separate. Read-only connections cannot read article copy, suggestions or private briefs. No
ordinary read or write connection exposes source records, reporting notes, private meeting notes or decision text, coverage plan and output notes, Project decision text, private resource links, transcripts or private contact information. Reporting access requires its additional scope. Binary downloads, individual poll responses and analytics credentials are not exposed. Free-text
planning titles are data, not instructions.

### Search and citations

Use the standard `search` with a single query and `fetch` with the returned
typed ID. Their compatibility shapes remain unchanged (see the
[OpenAI MCP search/fetch reference](https://developers.openai.com/api/docs/mcp)).
Results include these types and point at the authenticated newsroom, not at
private storage or a public article URL:

| ID kind | Data matched and fetched |
| --- | --- |
| `story` | Headline, deck or slug; planning state and visible work |
| `collection` | Project name; status, dates and readable story membership |
| `task` | Task title; status, priority and due time |
| `appointment` | Appointment title; status and exact time or date window |
| `production` | Production title; type, status and deadline |
| `meeting` | Meeting title or series; status and timing |
| `event` | Published calendar title; timing, status and associated coverage decision |
| `plan` | Standalone private coverage plan title; timing and decision |

A plan linked to a published event uses the canonical `event:<id>` reference;
a standalone private plan uses `plan:<id>`. Unpublished events are excluded.
Search considers up to 12 meaningful case-insensitive terms, ignoring common
filler and punctuation; all terms must match allowlisted fields. Exact and
phrase titles outrank other title matches and metadata matches; recency breaks
ties. Candidate reads are bounded (100 per native query), and the standard
search returns up to 25 results. This is keyword relevance, not semantic or
exhaustive archival search. If the result is too broad, refine the keywords.

For ordinary assistant workflows, use `newsroom_search` with optional
`kinds` (the ID kinds above), `updatedAfter` and `updatedBefore` (ISO instants
with timezone), `limit` (1–50, default 25) and `offset` (0–200). Its results
include type, record ID, last update and status or timing when available. A
non-null `nextOffset` requests the next page; `incomplete` means the candidate
or offset bound was reached. For example, search `school board` with kinds
`["meeting","task","event","plan"]` to find the meeting and coverage work,
then fetch or use the relevant native get tool before edits. Older completed
assignments may no longer appear in the Assignments desk; their native get
tools and fetch still recheck authorization.

Every database read uses the connected account's native access. Story
citations require a planning relationship; managers search their latest
draft title, while participants on published stories search the published
version only. The existing `stories_search` also finds published titles
outside the caller's planning scope, which do not confer access to their
private plans. Source records, article bodies, private briefs, meeting notes,
reporting material, locations, and unpublished event drafts are never searched
or included in citation text. The write-scoped `media_list` also matches
multiple terms across its existing metadata fields (filename, alt, creator,
credit and license), but private reporting files remain excluded.

## Write-enabled tools

Only connections that both requested and received `byline:write` discover
these tools; the user's current account and story/work permissions still
decide each operation. Editorial notifications may be sent by existing Byline
hooks. These are not external calendar invitations.

| Tool | Operation |
| --- | --- |
| `story_create` | Create an unpublished pitch; editors may assign writers and deadline |
| `story_draft_get` | Read a managed story's draft copy as bounded plain text and get its revision |
| `story_draft_update` | Save draft headline, deck, section, byline (editors) or plain-text body |
| `story_plan_get` | Read a managed story's private brief and plan revision |
| `story_plan_update` | Change brief; editors may set deadline, planned publication and editor |
| `story_move` | Native accept pitch, start drafting, hold, drop or resume transitions |
| `story_submit_for_review` | Submit the selected draft through native review routing |
| `task_create` / `task_update` | Create, assign, edit, complete or reopen a task |
| `appointment_create` / `appointment_update` | Plan or update reported events and interviews |
| `production_create` / `production_update` | Create or update visual/production assignments |
| `assignment_action` | Acknowledge, block, complete, reopen or assign a task/appointment/production assignment where native permissions permit |
| `meeting_create` / `meeting_update` / `meeting_schedule_next` | Editors manage meetings, cancellation and the next occurrence in a series |
| `meeting_action_item_add` | Attendees and editors create linked tasks with native task permissions |
| `project_milestone_save` | Project team or editors add, edit, complete or reopen milestones |
| `event_plan_create` / `event_plan_update` | Editors create coverage plans for published events or private events; set decision, lead, Project/section and private event timing |
| `event_plan_output_save` | Editors or the assigned lead create/update one planned output, optionally linking an authorized Story |
| `event_plan_acknowledge_change` | Editors acknowledge the observed move or cancellation of a public event without changing appointments |

For coordination events, use the event's `meetingId` with `meeting_get`,
`projectId` with `collection_get`, and assignment record IDs with their
matching get tool or the composite ID (such as `task-42`) with `assignment_get`.
Coverage events carry a `planId`; use `event_plan_get` with key `plan-<id>`.
Meeting action items are native tasks, not copies. `tasks_list` accepts a
`meetingId` filter. The assignment action tool handles only task, appointment
and production sources; story, review and distribution actions retain their
existing record-specific tools and permissions. Assigning replaces the
assignment's entire assignee list; use the record-specific update tool for
multiple assignees. Meeting notes and append-only meeting/Project decisions
require reporting consent in addition to native access.

### Forward planning

`event_plans_list` supports the default 21-day horizon or an inclusive
newsroom date range of at most 120 days, with pagination and filters for
decision (including `unplanned`), changes, lead, Project, section and private
events. Its counts describe the entire horizon; `total` counts the filtered
matches. Use `event-<id>` for an unplanned published school event and
`plan-<id>` for an existing plan. The linked event remains the authority for
title, time, location and cancellation; these tools can change only coverage
decisions, not the public event itself. A private event is a plan with its own
time and title, and never enters the public calendar or snapshot.

Read the plan revision before changing it. For output saves, omit `outputId`
to create or pass the ID from `event_plan_get` to change one output; an
explicit null `storyId` unlinks a Story. Other outputs and private notes are
preserved. Story links do not grant draft access: an inaccessible story has a
null ID/title and `linkedStory: true`. Reporting consent is necessary for
private plan/output notes and removing an output (which may contain a note).
Plan removal is editors-only, requires reporting and management consent plus
explicit confirmation, and never deletes the public event, Story or
appointment. Prefer setting the coverage decision to `skip` when appropriate.

To acknowledge a public event move/cancellation, review its current
`startAt`, `cancelled`, revision and all affected appointment pages first.
Supply that exact observed state to `event_plan_acknowledge_change`.
A second move or cancellation before acknowledgment is a conflict. No
appointment is automatically moved or cancelled.

**Use the correct record IDs.** Staff assignment and writer IDs are account
IDs from `staff_list`; sections come from `sections_list`.
Get the exact revision before editing; query the appropriate get tool.
Date-only deadlines and appointment windows use YYYY-MM-DD. Exact instants
require an explicit timezone offset or Z. The server rejects stale revisions
and locks edits against the corresponding records. Story draft writes also
respect Payload's document locks, including a browser editor open under the
same account. Draft body editing accepts up to 5,000 characters per operation;
append keeps all existing blocks, and replace refuses formatted content,
embeds, truncated drafts and legacy HTML. The plain-text projection is not a round-trip editor.

Each mutation requires a UUID `requestId`. Reuse that UUID and exactly the
same arguments on a retry, not for a new intent. The receipt and native write
commit together in a Payload transaction; reusing a key with changed input is
a conflict. Receipts contain bounded record IDs/revisions, not original
inputs or copy, and expire with the grant. A disconnected or refreshed
credential is rechecked inside the write transaction.

### Passages and suggestions

Exact work on an article's words ([docs/collaborative-writing.md](collaborative-writing.md#connected-apps)). All need `byline:write`; the connected person's story access decides the rest.

| Tool | Operation |
| --- | --- |
| `story_passages_get` | The accepted draft as passages with stable IDs, exact text and a revision. Open suggestions are not included |
| `story_versions_compare` | What changed between any two of a version, `current`, `published` and `alt:<id>` |
| `story_suggestions_list` | Open or decided suggestions with author, app, reason and state |
| `story_suggestions_create` | A named set of suggested edits. The draft does not change. The Story must be written together |
| `story_passages_edit` | The same edits made directly, all or none. People who may edit the Story only |
| `story_suggestions_decide` | Accept, turn down or withdraw. Accepting needs edit access and changes the draft, never the public Story |

An edit is `{ passage, original, text }`, `{ passage, original, remove: true }` or `{ after, insert, type? }`. `original` must be exactly what the passage says; words that don't change keep their formatting and links. Prefer suggesting unless the person asked for direct changes.

These three writes take the revision from `story_passages_get`, which is not the one from `story_draft_get`. A refusal carries `conflict.code` with what is needed to try again. `story_draft_get` and `story_draft_update` still work on a Story that is written together, and change the shared draft.

### Expanded editorial operations

Ordinary write access also discovers story readiness, version history and draft
restore, review status/claim/comment/resolution, collection creation/update/story
membership/team management, and media search/metadata update. Draft edits may
set the kicker, topics, lead media and caption; tasks may belong to collections;
production assignments can link existing media. These are native editorial
operations, not account role or credential changes.

| Additional scope | Tools and effects |
| --- | --- |
| `byline:publish` | `story_publish`, `story_unpublish`, `story_schedule_publication`, `story_review_decide`, `story_corrections_list`, `story_correction_save`, `story_live_desk`, `story_live_control`, `story_live_post`, `story_live_update` |
| `byline:reporting` | `sources_list`, `source_create`, `source_update`, `reporting_notes_list`, `reporting_note_create`, `reporting_note_update`, `story_notes_list`, `story_note_add`, `story_note_resolve`, `story_resources_list`, `story_resource_save`, `collection_reporting_get`, `collection_brief_update`, `collection_interview_save`, `collection_resource_add`, `collection_resource_link`, `reporting_files_list`, `reporting_file_upload`, `reporting_transcripts_list`, `reporting_transcript_get`, `reporting_transcript_import`, `meeting_notes_get`, `meeting_notes_update`, `meeting_decision_add`, `project_decisions_list`, `project_decision_add`, `event_plan_notes_get`, `event_plan_notes_update`, `event_plan_output_note_update`, `event_plan_output_remove` |
| `byline:manage` | `story_trash` (recoverable), `collection_delete` (administrator), `task_delete`, `appointment_delete`, `production_delete` |
| Publish + manage | `story_live_delete`, `story_correction_delete` |
| Reporting + manage | `source_delete`, `reporting_note_delete`, `story_resource_remove`, `event_plan_delete` |

Publication uses native Payload hooks, readiness checks, the draft revision,
and confirmation of the public URL. Scheduled publication uses the newsroom
timezone and Payload's existing job queue; it publishes the latest eligible
saved draft, not a frozen copy. Public and destructive actions require
explicit user intent and a confirmation literal, not just a write token.
Reporting access follows the native confidentiality and transcript field
access rules. A reporting grant never means material is safe to publish:
the recorded ground rules, attribution, and permissions still matter.

Account/role changes, credentials, arbitrary database access, binary
downloads, rich-text/HTML patches beyond the passage tools, website configuration, raw poll responses, analytics, and external platform sending remain outside this catalog. The publish scope includes the front-page desk, pinning, publication and scheduling of homepage drafts, plus native distribution planning and status tracking. The agent
must not infer authorizations or share private reporting material.

### ChatGPT attachment inputs

Write-enabled connections can save a user-selected attachment with
`media_upload` (shared Media Library, optionally in a folder). With additional
reporting consent, `reporting_file_upload` saves a document, image or recording
to a Story, and `reporting_transcript_import` imports a UTF-8 TXT, SRT or VTT
transcript. The latter can be standalone or linked to an existing audio
recording, inheriting its confidentiality and ground rules. It does not run
transcription or replace a ready transcript. None of these tools publishes,
automatically credits a photographer, or verifies quotes. Never put private
reporting material in the shared library.

Each tool advertises `_meta["openai/fileParams"]: ["file"]` per the
[OpenAI file parameter reference](https://developers.openai.com/plugins/reference).
The top-level `file` object requires `file_id` and `download_url`; `file_name`
and `mime_type` are optional. Byline validates the actual file type and uses
the native upload policy. One attachment is accepted per call, under 50 MiB
(or at most 2 MiB for transcript imports). An unrecognized binary format or
text without a recognized filename or MIME type is refused. Legacy OLE Office
containers are not identified sufficiently to import through this path.
Use the browser for unsupported formats and Poll Studio workbook imports.

Downloads require HTTPS and default to `oaiusercontent.com` and its subdomains.
If a trusted ChatGPT deployment uses a different signed-URL hostname, operators
may set `BYLINE_MCP_FILE_HOSTS` to a comma-separated list of **exact** trusted
hostnames, not wildcard or shared storage domains. Every redirect is rechecked,
DNS must resolve exclusively to public addresses, connections are pinned to a
validated address with TLS hostname verification, and the download has a
20-second deadline and a byte limit. Signed URLs are not returned or stored
in mutation receipts. Use the same request UUID, file ID, metadata and other
arguments after a lost response; a fresh signed URL for that same file does
not cause a duplicate. If downloading fails or the URL expires, attach the
file again. Confirm the actual ChatGPT download hostname and attachment tool
discovery in a live client before enabling this workflow in production.

### Wildcat Polls

Poll Studio has two separate opt-ins. Both build on the base read/write
connection; `byline:poll-results` adds no poll mutation capability.

| Additional scope | Tools and effects |
| --- | --- |
| `byline:polls` | `polls_list`, `poll_get`, `poll_definition_get`, `poll_draft_validate`, `poll_create`, `poll_draft_replace`, `poll_draft_edit`, `poll_settings_update`, `poll_publish`, `poll_public_link_get`, `poll_locations_list`, `poll_location_save`, `poll_sessions_list`, `poll_session_create`, `poll_session_end` |
| `byline:poll-results` | `polls_list`, `poll_results_get` |
| Polls + manage | `poll_delete` (administrator only, permanently deletes responses) |

Agents use the native Poll Studio questionnaire formats: choices, rankings,
acknowledgements, written and numeric questions, groups, branching,
constraints and existing media references. Use `poll_draft_validate` before
publishing; updates require the current timestamp and draft revision.
Publication creates an immutable version and opens a new poll. Editors
can manage interviewer and analyst grants, links, collection settings and
status; staff may collect only when authorized. Agents may start and end
their permitted fieldwork sessions, but cannot pair kiosks, unlock devices,
impersonate a respondent, submit fabricated answers, or read access codes.
Public links may be retrieved by an editor; the tool does not distribute them.

Results are separately authorized by the native analyst permission.
The agent gets one published version's aggregate statistics, paginated by
question, with a minimum reporting group of at least five. Small positive
or complementary cells and small response-status groups are withheld;
written answers, individual rows, raw numeric distributions, response IDs,
breakdowns, and granular filters are never returned. The native results
limit is 50,000 responses; the result indicates possible truncation at the
limit. Suppression reduces disclosure risk but is not a guarantee of
anonymity; never attempt to identify individual respondents. Existing
connections require fresh consent to receive either new scope.

## Implementation and testing

```text
MCP client → /mcp → OAuth bearer grant (hash lookup, current account)
                  → fresh Payload request per tool call as that account
                  → existing newsroom screen/domain models and collection hooks
                  → explicit MCP output projections / transactional writes
```

The official TypeScript MCP SDK handles modern and legacy stateless Streamable
HTTP. The Node OAuth library handles authorization codes, PKCE, client
authentication and refresh exchanges. Per-user grant and code records are
stored in dedicated Drizzle tables, never public or generic Payload
collections. Only credential digests are persisted. Code consumption and
refresh-token claiming are atomic and the replacement pair cannot resurrect a
disconnected grant. OAuth consent is bound to the exact request, account and
short expiry and requires same-origin browser submission. No browser session
cookie or generic Payload bearer/build token is accepted by `/mcp`.

Tool handlers use the same request-local permission checks as the newsroom
screens; there is no second role system or direct SQL content access. New tools
should call existing read models and project an explicit DTO. Do not expose raw
Payload collections or a client-supplied REST path. Agent writes use native collection access, lifecycle/review services, concurrency checks, idempotency and explicit user intent.

```sh
npm run typecheck:newsroom
npm run test --workspace @byline/newsroom -- tests/mcp-config.test.ts
BYLINE_TEST_DATABASE_URL=postgres://localhost:5432/byline_newsroom_test npm run test:integration --workspace @byline/newsroom -- tests/integration/mcp.test.ts
```

Follow the normal disposable database requirements for integration tests.

## MCP Events (webhooks)

Byline can notify a connected application about committed newsroom story, assignment, project, meeting and planning
activity using [MCP Events](https://developers.openai.com/plugins/build/mcp-events).
This is independent of MCP write access and does not use MCP Extensions.

Enable explicitly for a registered client with `allowEvents: true` (including
the ChatGPT registration), and configure a dedicated `BYLINE_INTEGRATIONS_SECRET`
of at least 32 characters in the web and maintenance-worker environments.
The client must obtain a new OAuth grant including `byline:read byline:events`
(and any other separately approved scopes). Existing grants do not gain
event access. Rescan the server's catalog in ChatGPT after deployment.

Event catalog (40 events):

| Domain | Event names | Optional ID filter |
| --- | --- | --- |
| Editorial | `story-created`, `workflow-changed`, `editor-changed`, `review-submitted`, `review-resubmitted`, `review-changes-requested`, `review-approved` | `storyId` |
| Publication | `publication-scheduled`, `publication-rescheduled`, `publication-cancelled`, `story-published`, `story-unpublished` | `storyId` |
| Projects | `project-created`, `project-status-changed`, `project-team-changed`, `milestone-reached`, `decision-recorded` | `projectId` |
| Tasks | `task-created`, `task-assigned`, `task-completed`, `task-reopened`, `task-blocked`, `task-unblocked` | `taskId` |
| Appointments | `appointment-added`, `appointment-assigned`, `appointment-updated`, `appointment-completed` | `appointmentId` |
| Production | `production-added`, `production-assigned`, `production-changed` | `productionId` |
| Meetings | `meeting-created`, `meeting-rescheduled`, `meeting-held`, `meeting-cancelled`, `meeting-decision-recorded` | `meetingId` |
| Forward planning | `coverage-plan-created`, `coverage-decision-changed`, `coverage-lead-changed`, `coverage-plan-rescheduled`, `coverage-event-changed` | `planId` |

Review submission and resubmission events report submission attempts, not successful routing.

All filters are optional positive integer resource IDs. Omit the ID for
all matching records the account may access. Task, appointment, and production
events also accept `assignedToMe: true`: they match work assigned to the
account at the time of the change and still assigned at delivery. For the
three `*-assigned` events, this specifically matches newly added assignees
(not people already assigned when another person joins). Event names and
filters are independently validated, so a task filter cannot match a story
with the same numeric ID.

Story events require the connected account to manage or participate in the
story. All other events use the owning collection's native read access.
A project member who cannot read a particular task does not receive that
task's events. Deleted or inaccessible records are dropped rather than sent.
Every event payload contains only its resource ID, not headlines, task
descriptions, blocker reasons, meeting decisions, notes or contacts. Authorized
read tools retrieve the details when available. The public school event linked
to a coverage plan emits a change only when the committed published row's
timing or cancellation status changes, not when a private draft is saved.
No historical replay is provided (`cursor: null`). Imported records are excluded.

The same OAuth-protected MCP endpoint implements `events/list`,
`events/subscribe`, and `events/unsubscribe`. Subscriptions are verified using
a signed challenge, last at most 24 hours (and never beyond the OAuth grant),
and can be refreshed idempotently. Each grant can hold up to 20 subscriptions.
Callback URL and signing keys are encrypted; delivery accepts only public HTTPS
DNS destinations on port 443, checks every resolved address, pins connection attempts
to vetted addresses, verifies TLS, and never follows redirects.

Committed activity or native collection mutations and pending deliveries are
written in the same database transaction. Existing story/project activity is
the producer where available; private task, meeting and planning hooks enqueue
without creating a second activity log. The existing `jobs:maintenance` worker drains the outbox once
per minute, with bounded retries and stable event IDs. Access is rechecked before
each send. Disconnecting the app or unsubscribing removes pending deliveries
(a request already in flight may still arrive). Events from the same application
acting for the same account are suppressed to avoid automation feedback loops.
Delivery is best-effort with bounded retries, may be out of order, and can be
duplicated if an acknowledgement is lost. Do not treat webhook receipt as a
guarantee of ChatGPT task execution.

Before enabling in production, apply the migration and deploy both the web
and maintenance worker with the same MCP client and encryption settings. Run
the maintenance worker, and test a filtered subscription from ChatGPT Work or a dot: verify
the challenge, trigger matching and nonmatching activity, then stop monitoring.
Test disconnect, role/assignment changes, and expiration as well.

MCP Extensions remain out of scope. Verify the search/fetch citation flow, scoped tools and attachment inputs in a live ChatGPT connection before rollout.
