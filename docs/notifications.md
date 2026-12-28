# Notifications

Byline tells people about their own work in three places: the inbox behind the
bell, Web Push on the devices they turn on, and email when SMTP is configured.
Triggers are in `apps/newsroom/src/newsroom/notification-hooks.ts` (and the
review, live desk, Distribution, Front Page and job paths that call `notify()`);
the rules are in `src/domain/notifications.ts`.

## Inbox

**Waiting on you** lists what asked for something that is not done yet: a review,
requested changes, an assignment, a live update at the desk, blocked work, a
failure. Reading a row does not remove it; finishing the work does, whoever
finishes it. A kind with no record to check (a failed job, being added to a
byline) leaves once read. Everything else is under Updates. Work that is still
open is kept past the retention window and listed however old it is. Repeats about one
thing are one row. Tasks, media work and appointments can be acknowledged from
the row (**Got it**). The list is a popover on a computer and a drawer on a phone.

## Push

Each person turns push on per device from the bell. An iPhone or iPad only
offers it after Byline is added to the Home Screen and opened from there.

- Kinds are chosen per channel; push is on for all of them by default.
- **Quiet overnight** (default on) holds pushes from 9 p.m. to 7 a.m. newsroom
  time. The live desk and appointment reminders are not held.
- Something already read is not pushed. A later push about the same thing
  replaces the earlier one.
- Tapping a push opens that screen in a window that is already open (through the
  unsaved-work guard), and marks it read.
- Signing out turns push off on that device. A person can remove their other
  devices from the settings.
- Lock screens show the same sentence as the inbox, including the headline of an
  unpublished story.

`public/byline-sw.js` only shows and opens notifications; it caches nothing.

## Setup

Generate one key pair and set it on the web service **and every worker**:

```sh
npx web-push generate-vapid-keys
```

```
BYLINE_VAPID_PUBLIC_KEY=
BYLINE_VAPID_PRIVATE_KEY=
# Optional contact for push services; defaults to the newsroom's https address.
BYLINE_VAPID_SUBJECT=
```

Changing the keys makes every device turn notifications on again. Without keys,
push is off and the settings say so. Push needs HTTPS (or localhost). The
`maintenance` worker sends push and email (`jobs:maintenance`, every ten
seconds); a production Compose file with its own worker command should match.
Run the `web_push` migration before starting the new release.
