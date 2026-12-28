# Reporting

Reporting is the raw material a Story is built from. It lives **inside the
Story** (the **Reporting** section of the Story's Plan workspace, see
[the Story screen](story-screen.md#plan)), never as a separate app.

> Capture once. Preserve provenance. Route by context. Verify deliberately.
> Publish deliberately. Reuse everywhere.

> Journalists capture information; they do not file it into Byline's database
> architecture.

## The Story-centric model

| Layer | What | Where it lives |
| --- | --- | --- |
| Plan | brief, workflow, team, Sources, Appointments, tasks, production | existing Story planning (unchanged, authoritative) |
| Material | notes, links, photos, recordings, documents | the capture's canonical home (below) |
| Journalism | transcript, verified selection, Reported Quote, live update | transcripts, selections, the article body, Live |
| Output | website, Front Page, (Distribution) | the published Story, [Front Page](front-page.md) |

## Capture routing

A capture is routed to **one canonical home** by `routeCapture()`
(`apps/newsroom/src/domain/reporting.ts`), the only place the decision is made:

| Capture | Canonical home |
| --- | --- |
| typed private note | `reporting-notes` |
| pasted reporting URL | the Story plan's existing Files & links |
| photograph taken for publication (Field Mode) | Media (the one asset system), with capture provenance |
| interview recording, document, anything dropped into Files | private `reporting-files` |
| imported transcript | `reporting-transcripts` |
| live text for readers | `live-updates` |

There is no polymorphic "materials" table. The **Story Material read model**
(`reporting/material.ts`, `GET /api/byline/stories/:id/reporting`) assembles one
chronological feed from those homes. It carries transcript *summaries* only:
a transcript body loads when it is opened.

## Context inheritance

`resolveCaptureContext()` (`reporting/context.ts`) resolves, once and on the
server, what Byline already knows: the Story, an Appointment (and its Source),
a Source, the person's one open production assignment (photos, when
unambiguous), the uploader and the time. A recording made from "Interview Coach
Smith" is filed with that Appointment and Source without anyone choosing them.
Screens pass where they were opened from; they never re-derive relationships.

Captures are idempotent on a client key (`clientKey`, unique per collection):
a retried submission returns the first record (`duplicate: true`).

## Ground rules

Sources record `groundRules` (`unspecified`, `on-record`, `background`,
`off-record`), `recordingPermission` and a note. These are facts a reporter or
editor enters; software never infers them. Captured material copies them as a
**snapshot** (`groundRules` on files, transcripts and selections), so a later
Source edit never rewrites what was agreed for an interview already recorded.

`quoteUse()` decides what a quote may do next:

- on the record: the normal verified-quote path;
- background or unspecified: allowed, with the restriction shown before any
  public-use action; Byline never writes attribution for background;
- off the record: kept, searchable and highlightable privately, but **never**
  offered for one-click insertion. An editor may approve public use with a
  reason (`/selections/:id/off-record-override`), which is recorded in the
  Story's activity. A Story save that references off-the-record words without
  that approval is refused (`guardOffRecordQuotes`).

## Confidentiality

Every reporting record has `confidential`. Access (`access/reporting-context.ts`)
is SQL-level, so lists, counts, REST reads and the file route all obey it:

| Material | Who sees it | Who changes it |
| --- | --- | --- |
| normal | the Story's managers and participants | creator, the Story's managers, assigned editor, administrators |
| confidential | **only** the creator, the Story's *assigned* editor and administrators | the same three |

Being an editor, a contributor or holding a production assignment does not
grant confidential material. A recording's confidentiality propagates to its
transcript and selections. Changes are logged in the Story's activity.

## Private files

`reporting-files` is a Payload upload collection with its own directory
(`BYLINE_REPORTING_LOCAL_DIR`, default `apps/newsroom/reporting-files`), never
Media's. Files are served only by Payload's file route, under the collection's
read access, with `Cache-Control: private, no-store`. Nothing here is in any
public projection, snapshot, feed or build. Promoting outside material for
publication is a separate, deliberate Media workflow.

It keeps audio, PDF, Word, Excel, PowerPoint, RTF, text, Markdown, CSV, zip,
MP4 and QuickTime video, and images (`REPORTING_FILE_MIME_TYPES`). An image's
tile uses `GET /api/byline/reporting/files/:id/preview`: a small copy made for
that request under the same read access and never stored. HEIC has no preview.

Payload's multipart limit is the larger of Media's (50 MB, still enforced for
Media) and reporting's (300 MB, for long interviews).

## Transcripts and provenance

A transcript belongs to one recording and one Story and stores Byline's own
provider-neutral segments (`domain/transcript.ts`):

```ts
type TranscriptSegment = { id: string; startMs: number | null; endMs: number | null; speaker?: string; speakerKey?: string; text: string };
```

New transcripts are reporter-provided. `speaker` is the name or label present in the
uploaded transcript. `speakerKey` remains supported for transcripts created by the
retired machine-transcription system so those records can still be edited and reviewed.
Legacy `SPEAKER_00` labels are displayed as **Speaker 1** and stay scoped to one
transcript.

The schema still accepts the historical state/origin/provider fields so existing
machine transcripts remain readable. New imports are saved immediately as **ready**,
with **manual** origin and no transcription provider. Segment ids are stable: editing words
or renaming a speaker keeps timing and ids; stale edits are a 409.

Manual import accepts `.txt` (untimed paragraphs, optional `[mm:ss]` stamps,
`Name:` speakers), `.srt` and `.vtt` (`<v Speaker>` voices).

Selections (`transcript-selections`) are **snapshots** of the words, timing,
speaker, attribution and ground rules, never character offsets. They start
**saved**; a reporter marks a quote **verified** only after listening to its
attached recording. Transcript-only material has no audio to verify against, so
its quotes remain unverified. Changing the words un-verifies a quote. Uploading
a transcript never verifies one.

The chain stays inspectable (`GET /api/byline/reporting/selections/:id/provenance`):

```
Source → Appointment → Recording → Transcript → Selection → Verified quote → Reported Quote → Story
```

Existing Reported Quote blocks with linked reporting provenance carry the
selection's id in a private block field (`reportingSelection`). The semantic
article body never includes it (tested), so it never reaches Live Preview, a
snapshot or the public site. Each Story save maintains the indexed reverse
relationship `transcript-selections.usedIn`; no rich text is scanned on reads.

## Transcript workflow

Byline does **not** run speech-to-text, Whisper, PyTorch, CUDA or speaker
diarization. Uploading or recording interview audio only saves the private
recording. It never starts a background job and never sends the audio to a
transcription service.

A reporter adds a transcript deliberately:

- **For a recording:** use **Add transcript** in the recording's menu and upload
  `.txt`, `.srt` or `.vtt`. The transcript attaches to that exact recording
  and inherits its Story, Source, Appointment, confidentiality and ground-rule
  snapshot.
- **Without a recording:** use **New → Transcript without a recording**. Byline keeps the
  uploaded transcript file as the private reporting document that owns the
  transcript.
- **Replace:** an existing transcript can be replaced by uploading a new file
  from the recording. Saved quotes remain snapshots of what the reporter saved,
  including verification status; only the transcript text is replaced. This also
  provides a clean escape hatch for any incomplete transcript left by the retired
  automatic system.

The old machine-transcription columns and migrations are intentionally retained
for backward compatibility. They are not an active execution path and can be
removed only in a future data migration after old records no longer need them.

Reporting provenance is protected from destructive cleanup. A recording cannot be
deleted while one of its saved quotes is used in an article, and an individual
saved quote cannot be deleted while it is referenced by an article. Remove the
Reported Quote from the article first; once `usedIn` is empty, ordinary cleanup
is allowed. Unused recordings with transcripts or saved quotes require an
explicit destructive confirmation in the UI.

## Screens

- **Plan → Files**: one folder. Drop files anywhere on it or use **New** (Upload
  files, Note, Link, Record an interview, Transcript without a recording, Open
  in Field Mode). Everything shows together, newest first, as tiles or a list
  (remembered per account), with search and a filter that offers only the kinds
  the Story has. Clicking opens a thing; its menu (or a right-click) has the
  rest: edit, make confidential, add or replace a transcript, remove. A file
  Byline can't keep says so before it uploads (`reportingUploadProblem`).
  Whatever is dropped or uploaded here is private to the Story, photos
  included; photos for publication go in through Media (or Field Mode).
- **Sources** (a Sheet from Files): the Story's sources with their ground rules,
  and its appointments. **Record** or a note started there is filed with that
  person. The Interview panel records in the browser or uploads an existing
  audio file (`recordingUploadProblem`); either becomes the same private
  recording. Add the transcript from the recording's own menu so it is always
  attached to the right interview.
- **Transcript** (`?transcript=<id>`, a focused view with Back to Plan): pinned audio, timestamps
  that seek, the active passage following playback, an `InputGroup` search
  with next/previous and a count, in-place speaker and text edits, and a
  selection bar docked in the layout (never over the words) with Save
  highlight, Save quote and Copy. Source, ground rules and saved quotes sit in
  a Resizable panel at ≥880px, otherwise a Sheet.
Saved quotes and their verification status remain under Plan → Files.
Open a transcript to read or copy a quote and return to Write to edit the
article. Existing linked quote blocks retain their provenance.

## Privacy

None of `reporting-notes`, `reporting-files`, `reporting-transcripts` or
`transcript-selections` is in `public/tracking.ts`; reporting writes never
advance the public revision (tested). Hard-deleting a Story removes its
reporting material and files.

## Validation

```sh
npm run typecheck:newsroom
npx vitest run tests/reporting-domain.test.ts                      # in apps/newsroom
npx vitest run --config vitest.integration.config.ts tests/integration/reporting.test.ts
```
