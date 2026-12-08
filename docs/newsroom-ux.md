# Payload newsroom workflows

Byline uses Payload's document form, locking, drafts, autosave, version history
and scheduled publication. The screens below are the normal editorial
interfaces. **System administration** remains the administrator escape hatch
for maintenance, migration and inspection.

| Records | Editable in Byline | System-owned or deliberately deferred |
| --- | --- | --- |
| Stories | Write: headline, deck, kicker, Section, Topics, ordered byline, lead Media and caption, body, format, YouTube URL, presentation, immersive headline position, reporting note and live coverage state (editors). Edit URL: slug and, for editors, first publication instant. History: publication, versions, corrections and copy tools. Editors can move a Story to Trash from its publication menu, which also cancels any scheduled publication. | IDs, joins, author attribution on versions, timestamps, generated video facts and import provenance are system-owned. Imported HTML stays read-only; reviewed conversion is separate. Live updates are posted from the Story's Live tab ([live coverage](live-coverage.md)). |
| Pages | Site → Pages: title, slug, published parent, summary, prose body, search indexing, native draft, publish/unpublish and schedule; History lists recent versions. | First publication instant and record metadata are system-owned. Comparing or restoring Page versions still uses the native Payload fallback. Code-owned institutional pages and the sports archive keep their existing public routing. |
| People | People / My profile: name, slug (editors), pronouns, newsroom role, short and long bios, portrait, status, directory/profile visibility, public email and social profiles. Administrators manage that Person's newsroom access, sign-in email and access level from the same Person screen; editors can create guest contributors without creating accounts. | IDs, the underlying auth record/link, Google subject, legacy IDs and timestamps are system-owned. Raw Accounts remain only in System administration as a maintenance fallback. |
| Media | Library: upload, filename display, alt text, creator, credit, copyright, license, source URL, capture date, folder, focal point and supported crops. | Filename, MIME, dimensions, original and generated files, uploader, hashes, preparation state and revisions are system-owned. Where used scans native article blocks and other known relationships. Imported HTML references and retained versions are not shown in the inspector; retained native Story versions still protect files from deletion. |
| Sections | Site → Sections: name, slug, description, internal visibility. | IDs, legacy IDs and timestamps are system-owned. An internal Section has no public Story paths. |
| Topics | Site → Topics: name, slug, description. Staff can create a Topic while editing a Story. | IDs, legacy IDs and timestamps are system-owned. Topic landing pages are not published; the topic facts are used in Story metadata. |
| Publication | Site → Publication: identity, location, locale, timezone, public URLs, branding assets and dimensions, section descriptions, ordered navigation and social profiles, feature switches, licensing and SEO defaults. Save draft and Publish settings are separate. | Weekly Wildcat is the sole supported theme. No theme builder, secret management, private newsroom URL or public revision field lives here. Feature switches do not install distribution providers. |

A Person may have zero or one Byline sign-in account. Administrators grant,
edit, enable and disable that access from the Person; an existing unlinked
account with the same email is connected instead of duplicated. Byline sends no
invitation. Administrators can set a local fallback password; if left blank at
creation, Byline uses an unknown random credential until one is set. Disabling
access never changes the public profile, historical bylines or story history.

### School-issued Chromebooks

Before staff sign in, Byline checks the request's low-entropy
`Sec-CH-UA-Platform` hint for ChromeOS (falling back to the `CrOS` token
only when that hint is unavailable or unknown). A Chromebook may be
personally owned: this is a safety reminder, not enterprise management
verification. Ordinary websites cannot read Chrome's enterprise enrollment
or school domain; the [device attributes API](https://developer.chrome.com/docs/extensions/reference/api/enterprise/deviceAttributes)
requires an enterprise-installed extension. Network membership does not
establish device ownership, and an IP allowlist would miss devices at home.

The warning precedes password, saved-password and Google sign-in, including Google's
SDK, and the remembered account below: nothing about who signed in before is
shown until the notice is acknowledged. On detected Chromebooks, email and
password lead for a first-time visitor while Google remains one action away
(even on a dismissed personal Chromebook).
Acknowledgment lasts for that login view only. **This is a personal
Chromebook** remembers the choice using first-party browser-profile storage
(not the staff account); clearing the browser's site data or choosing
**Show Chromebook privacy warning again** restores the notice. A warning
icon remains in the desktop newsroom header for non-dismissed Chromebooks.
Byline does not fingerprint the device, collect serial numbers, or send the
choice to the server. No extension, district configuration or external
lookup is required.

The notice is advisory; it does not change Payload authentication or
authorization. School-managed devices may monitor what staff read or type
even on HTTPS sites. Use a personal or newsroom-owned device for
confidential reporting rather than relying on this warning as a security
boundary.

Story notes are private threaded discussions about the entire Story, with
replies and resolution. They are not attached to a selection of copy. Native
Lexical node keys do not survive the complete save/restore lifecycle as durable
anchors, so inline annotation is deferred. Tasks and Write own the task list
and format actions for a Story.

## Reporting, Field Mode, Front Page and Distribution

The Story screen has a **Reporting** tab ([reporting](reporting.md)): one
notebook of notes, recordings, documents, photos, links and live updates, with
transcripts, verified quotes and the article's Reporting sheet. Field Mode
(`/admin/field`, [Field Mode](field-mode.md)) is phone-first capture with an
offline outbox. The Front Page Desk (`/admin/front-page`, [front page](front-page.md))
pins published Stories into the code-owned homepage's slots and publishes or
schedules those changes.

Use **History → Distribution** for a single Story and **Publish → Distribution**
for the editors' cross-Story queue. The desk uses a table with a compact row on
phones, and both routes open the same detail Sheet. Each copy or image field
follows the published Story until someone chooses Custom. The final link
field validates in place. A confirmed post freezes its sent content in the
item's private history. [Distribution](distribution.md)

## Notifications

The bell in the Byline header is each person's inbox and settings. The same
notifications, each on by default, in the inbox and by email:

| Notification | Who is told | When |
| --- | --- | --- |
| Story assignments | A new story editor; a person added to a byline | The editor or byline actually changes |
| Ready for review | The story's editor (every editor when none is assigned) | Workflow moves into Editing or Ready, once per review |
| Story sent back | The story's writers | Editing or Ready returns to Pitch, Assigned, Reporting or Writing |
| Media assignments | New assignees of a production assignment | Assigned or reassigned |
| High-priority tasks | Assignees of a High or Urgent task | Newly assigned, or the task becomes High or Urgent |
| Task assignments | New assignees of any other open task | Assigned or reassigned; opens the task in Assignments when it has no story |
| Appointments | New assignees of an appointment | Assigned or reassigned |
| Publishing failures | Editors and administrators | Public snapshot or media preparation fails for good |
| Daily due digest | Anyone with something due | 07:00 on the worker clock: open tasks, media work and story deadlines due today or overdue, and today's appointments |
| Transcripts | Whoever uploaded or requested the recording | A transcript finishes (asynchronous, so the uploader is told) |
| Front Page failures | Editors | A scheduled homepage change could not be activated |
| Distribution assignment | New owner | An editor assigns or reassigns destination work |
| Distribution approval | Editors | Staff mark a destination that needs approval Ready |
| Distribution failure | Owner and editors | A delivery reports a failure |

Nobody is notified of their own change, and imports notify nobody. A
notification stores only references (story, actor, a short detail); headlines
and names are read when it is shown or sent, and an inbox shows a headline only
to someone who can read the story. Notifications are private to their recipient
and never part of a public projection. Read notices are removed after 60 days
and unread ones after 120.

Each person chooses In Byline and Email per notification in the bell's settings.
Choices are the account's own Payload Preferences
(`byline:notifications:preferences:v1`), not a Users field; editors and
administrators also see Publishing failures. Email is optional: set
`BYLINE_SMTP_URL` (a nodemailer connection URL) and `BYLINE_EMAIL_FROM`. Without
them the checkboxes for email are disabled and every notification stays in the
inbox. A failed send retries three times, then is recorded as failed on the
notification; delivery never delays a save. The `deliver-notification` and
`send-due-digest` jobs run on the `maintenance` queue, and the digest is a
scheduled job, so that worker must run with `--handle-schedules` (the
`jobs:maintenance` script does) and with `TZ` set to the newsroom timezone for
the 07:00 digest.

## Publication and URL changes

First publication normally stamps the time automatically. To migrate a Story
by hand, enter the original local time in Edit URL and set the Section and slug
to match the existing live address. Verify the pathname before publishing. Add
one row per migrated Story to
`apps/newsroom/tests/fixtures/permalink-parity.json` using the old live URL, the
original UTC instant, the Section segment from the live address, and the Story
slug. The included rows are synthetic Eastern-time boundary examples.
`npm run test:newsroom` checks pathname parity using the shared
`publicStoryPath()`; no external ID is required.

Publishing a changed Story or Page address confirms the new path. Updating a
Section slug in Site reviews the number of live Stories affected. Redirect
changes are written with their public mutation. A Section move or publication
timezone change recomputes the affected live Story paths; a Page move preserves
its published descendants' old paths. A Story remembers its last live path
while unpublished, so republishing after a URL change still preserves that
address. Aliases collapse to one hop. Manual
redirects are administrator-only and accept literal same-site paths. A record
whose destination is offline stays in Site, but is omitted from the deployment
until the target is public again. Fixed public pages can be redirect
destinations; code-owned paths remain reserved as sources.

The existing Snapshot v2 `redirects` dataset carries only ID, source,
destination and 301 status. The static build emits both slash variants for
directories and one exact rule for file paths in Cloudflare `_redirects`. The
public Worker does not look up redirects in Payload.

Scheduling is a native job, separate from a Story deadline and publication
target. Pending drafts and scheduled rewrites remain private to the Story's
managers. Only editors publish, schedule, unpublish or move Stories to Trash.
Moving a Story to Trash cancels its pending scheduled publication atomically;
the Story remains recoverable with its drafts, versions and newsroom planning.
Permanent deletion is administrator-only. Readiness reports fields, body
validation and publication Media issues; warnings are advisory. Content Health
is independent published-content maintenance.

## Dates, times and keyboard

Staff never meet the browser's native date controls. `@byline/newsroom-ui/components/date-fields`
is the one calendar-popover set: `DateField` and `DateButton` for a day,
`DateRangeButton` for a filter's first and last day (with quick ranges when the
newsroom's `today` is known), and `DateTimeField` for a day and time, which
shows the newsroom timezone and offers common clock times. Values are the same
wall-clock strings the native inputs produced (`YYYY-MM-DD`,
`YYYY-MM-DDTHH:mm[:ss]`); a picker never converts a timezone, so the newsroom's
rules above still apply. A control that is disabled for a reason the reader can
fix says so through `DisabledReason` (a tooltip on a focusable wrapper), never
silently.

Keyboard navigation lives in the shell (`ui/shell/shortcuts-model.ts`,
`shortcuts.tsx`): `?` lists the keys, `/` opens Search, `c` starts a story and
`g` then a letter goes to a destination, through the same guarded navigation as
a click. Single keys act only when nothing is being typed into and no menu or
dialog is open. Every navigation destination needs a `GO_KEYS` letter (a test
enforces it), and the help dialog is built from the same table.

## Operations

Video stories get their YouTube facts (title, thumbnail, duration, upload date)
from the `refresh-video-facts` job on the `maintenance` queue, queued whenever a
video Story with a YouTube URL is saved and its video has no facts yet. Facts
are stored by video ID in the private `video-facts` collection, not on the
Story, so a lookup never creates a Story version and is shared by every Story
using the video. Set `BYLINE_YOUTUBE_API_KEY` for duration and upload date;
without it the job uses YouTube's keyless oEmbed (title and thumbnail only, no
`VideoObject.duration`). An unknown, private or deleted video is retried up to
four times, six hours apart, and the Story still renders with its embed. A
newly learned fact is a public change only when a published Story uses the
video. Live Preview shows the embed and headline; the duration badge appears
once published.

Run `npm run jobs:maintenance --workspace @byline/newsroom` alongside the existing
workers, with access to the same completed snapshot directory. A Content Health
scan uses the current completed snapshot; wait for snapshot preparation if the
public revision just changed. The worker persists results and progress and never
scans on a page load. External checks use bounded HEAD requests to public IPv4
addresses (DNS pinned; no redirects or credentials). Unreachable destinations
and transient HTTP errors do not count as confirmed broken links.

The UX migrations add `redirects`, a private last public path on each Story plan,
Story version attribution fields,
`story_activity`, `story_notes` and its replies, and private `content_health` scan
records. The maintenance task extends Payload's native job task vocabulary.

### The sign-in page

The login screen follows Shadcn's `login-02` block: the sign-in controls in the
left half with the existing Weekly Wildcat logo above them, and a large
[Unsplash](https://unsplash.com/documentation) photograph in the right half,
inset 12–16px with rounded corners. The split applies to landscape screens at
least 900px wide; portrait tablets and phones get a single column, and the
photograph is not drawn or requested there (a `<picture>` source gated on the
same media query). The first request uses a credited high-resolution fallback
while the rotating pool refreshes after the response. Rate limits, errors and
unusable photo batches retain the last successful pool (or the fallback).
Without an Unsplash access key the fallback still displays; the key only
enables rotation. Set `BYLINE_LOGIN_PHOTOS=off` to opt out of Unsplash entirely.
If the CDN image itself cannot load, the panel remains neutral and sign-in
still works. `src/auth/unsplash.ts` owns the pool,
validation, referral parameters and attribution (shown bottom right). High-resolution
responsive sources account for the cover crop and device pixel ratio, bounded by
the original photo dimensions and a 5120-pixel maximum width. The page
follows the system's light or dark appearance (Byline itself is light-only) and
`prefers-reduced-motion`; the only motion is a 180ms fade between views.

**Remembered account.** After a successful sign-in the browser keeps a small
presentation hint in `localStorage` (`byline:remembered-account:v1`): first
name, initials, the account's email (to prefill the form), the last successful
method (`password`, `saved-password`, `passkey` or `google`; DBSC is a
protection on a session, so the underlying method is recorded), the time, and
when available a small local thumbnail of the signed-in account's linked
person portrait. The thumbnail is made from the authenticated Media library
preview, cropped to 144×144 pixels, bounded to 64 KiB of encoded data and stored
in the same record; it is never a private Media URL or original image.
Never a password, token, session, credential, key, role or DBSC information. It
is a UX preference, not proof of identity or authorization, and every value
read back is validated and bounded: corrupted, outdated, tampered or
90-day-old records (and blocked storage) mean a first-time screen. The record
is written only after the session exists (for DBSC, once binding succeeds) and
comes from the signed-in account (`/users/me`), never from what was typed or an
unverified identity. A failed attempt never changes it. Google's redirect flow
leaves the browser on a newsroom page with no script of ours having run, so the
server adds a two-minute `byline-signed-in=google` cookie (method only, set after
the session) and `RememberSignIn` in the admin layout records the account and
clears it. Nothing personal is ever put in a URL.

Returning visitors see their cached profile picture (initials if no portrait
was saved, including older records), "Welcome back, Gibson.", one prominent action
for the last method, **Other sign-in options** and a quiet **Not you?** (which
forgets the account). If that method is unavailable the next best one leads
(passkey, then saved password, then email and password). First-time visitors
see no greeting, Google first (email and password first on Chromebooks), and the
same quiet options, plus **Remember me on this browser** (on by default; off
forgets the account and stops remembering). The account menu has one
**Sign out**: when this device remembers the account it asks whether to keep it
(**Keep and sign out**) or clear it for a shared device (**Forget and sign
out**); with nothing remembered it signs out at once. Device-bound sign-in lives under **Advanced** in the options and is
never turned on by remembering. Storage and network failures never prevent
signing in.

### Modern authentication

- **Saved passwords (Immediate UI):** browsers advertising `immediateGet` and
  `PasswordCredential` offer "Use saved password" after the usual Chromebook
  warning. A user gesture requests password credentials only with
  `uiMode: "immediate"`. Selection sends credentials to the ordinary Payload
  password endpoint; unavailable/dismissed credentials fall back to the form.
  Chrome policy still governs password availability. Byline never stores a
  user's password in its own browser storage. Do not save passwords on shared
  or school-managed devices.
- **Passkeys:** on non-ChromeOS devices, My profile → Security lets staff
  name, register (within five minutes of a fresh sign-in), list and remove
  discoverable WebAuthn credentials. Sign-in requires authenticator user
  verification. The server derives the RP ID and origin exclusively from
  `BYLINE_NEWSROOM_URL`; no Google login or district cooperation is necessary.
  Enrollment and sign-in use single-use, expiring, browser-bound challenges
  backed by PostgreSQL, SimpleWebAuthn verification and ordinary Payload
  sessions. Only public keys and credential metadata are stored. Removing a
  passkey prevents future assertions, but does not revoke existing sessions.
  Account deletion removes credentials. Password and Google remain available.
  `BYLINE_PASSKEYS_ENABLED=0` disables the feature. ChromeOS is excluded
  conservatively, including personal Chromebooks; the device signal is advisory.
- **Device Bound Session Credentials (DBSC) pilot:** available by default on
  HTTPS (`BYLINE_DBSC_ENABLED=0` disables it). Explicitly opt in on password or
  passkey sign-in; Google is unchanged. The initial login issues a short-lived
  browser-bound registration grant, not a bearer login cookie. Only a signed
  ES256 registration proof creates the bound Payload session; its native JWT
  and cookie expire after at most five minutes. Renewals require single-use
  signed challenges using the registered public key. A successfully bound
  session has the original native seven-day deadline, which is fixed (not
  rolling). Ordinary Payload sessions have a seven-day rolling lifetime on all
  devices and can renew while active. Sign out on shared or school-managed
  devices when finished. The normal
  Payload refresh endpoint cannot extend a bound JWT. Logout and account
  deletion revoke bindings. Unsupported browsers can sign in normally.
  Use only on personal devices, not shared devices. Validate hardware-backed
  registration, automatic refresh and logout on supported Chrome before relying
  on it. It does not protect against monitoring or access to an unlocked device.

References: [Immediate UI](https://developer.chrome.com/docs/identity/immediate-ui-mode),
[WebAuthn](https://www.w3.org/TR/webauthn-3/),
[Chrome DBSC](https://developer.chrome.com/docs/web-platform/device-bound-session-credentials),
[DBSC working draft](https://w3c.github.io/webappsec-dbsc/).
