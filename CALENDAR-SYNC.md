# Calendar sync

Copies events from Ocean's other calendars into her Boss Queen IT calendar (ocean@bossqueenit.com), one way.
Each copy has the title, time, location and notes, with this at the top of the notes:

> Synced by AI Wing Woman from *(source)*. Edit the original there: changes made to this copy get overwritten.

followed by the organizer, the guests and their replies, and the join link. Because copies are busy events on
the booking calendar, the booking page won't offer those times, and in-person addresses count toward drive time.

## What it does
- Every 15 minutes (`netlify/functions/calendar-sync.mjs`), it reads each source from now to 60 days ahead.
- New events are copied. Changed events update their copy. Deleted, cancelled or declined events (and Outlook's
  "Canceled: ..." leftovers) have their copy removed.
- Nobody is invited to a copy and no emails go out. Guests are listed in the notes instead.
- Copies are **private** (anyone else who can see Ocean's calendar sees "busy"), have **no reminders**
  (the original calendar already reminds her), and keep the original's busy/free setting.
- No loops or duplicates: copies carry hidden tags and are never copied again; a meeting that's already on the
  Boss Queen IT calendar (same invite) isn't copied; the same meeting on two sources is copied once.
- If a source can't be read (expired link, sharing removed), its copies are left as they are until it works again.
  Removing a source from the settings also leaves its copies; delete those by hand if needed.
- At most 40 changes per run, soonest first. The first run on a busy calendar can take two or three runs.
- With `SYNC_ENABLED` not set to `true`, it only counts what it would do (dry run). See the counts in
  Netlify > Logs & metrics > Functions > calendar-sync. Logs show counts and error codes, never event details.

## Sources
**A Google calendar shared with ocean@bossqueenit.com** (best: includes guests and replies). In that calendar's
settings: Share with specific people > add ocean@bossqueenit.com > *See all event details*. Then add its id
(usually the email address) to `SYNC_GOOGLE_CALENDARS`. The existing Google sign-in already has read access.
If the client's company only allows sharing free/busy outside the company (Google's default), share with
*See only free/busy* instead: each busy stretch then becomes a **Busy (label)** block with no details. Put a label in
front of the id to name those blocks: `AMCrawford=ocean@amcrawfordinc.com`. Upgrading the share to full details later
replaces the busy blocks with full copies on the next run.

**An .ics link** (Outlook "Publish a calendar" with *Can view all details*, or Google's "Secret address in iCal
format"). Add it to `SYNC_ICS_FEEDS` as `Label=link`. The label is what the copy's note says it came from.
Outlook links may leave out the guest list. Treat these links like passwords: only in Netlify, marked secret.

## Netlify environment variables
| Name | Example | Required |
|---|---|---|
| `SYNC_GOOGLE_CALENDARS` | `AMCrawford=ocean@amcrawfordinc.com` (comma-separated, label optional) | one source needed |
| `SYNC_ICS_FEEDS` | `Gainesville Pride=https://outlook.office365.com/owa/calendar/.../calendar.ics` (comma-separated) | one source needed |
| `SYNC_ENABLED` | `true` to write; anything else = dry run | no (default off) |
| `SYNC_TARGET_CALENDAR` | defaults to the first of `BOOKING_CALENDAR_IDS` | no |
| `SYNC_DAYS_AHEAD` | `60` | no |
| `SYNC_VISIBILITY` | `private` (default) or `default` | no |
| `SYNC_MAX_WRITES_PER_RUN` | `40` | no |

After changing them: Deploys > Trigger deploy. `/api/booking/health` then also shows `syncEnabled` and
`syncSource1`, `syncSource2`, ... (`ok`, or a code such as `google_not_shared` = calendar not shared with this account,
`feed_404` = link no longer valid). Netlify runs scheduled functions on the live site only, not on deploy previews.

## Turning it off
Set `SYNC_ENABLED` to `false` (or delete the source settings) and redeploy. Existing copies stay; to find them,
search the calendar for "Synced by AI Wing Woman".

## Files
| Path | What it is |
|---|---|
| `netlify/functions/calendar-sync.mjs` | The 15-minute job |
| `netlify/booking-lib/sync.mjs` | What to copy, update or remove |
| `netlify/booking-lib/sync-sources.mjs` | Reading Google calendars and .ics links, writing copies |
| `netlify/booking-lib/ics.mjs` | .ics reader, including repeating events and time zones |
| `tests/sync.test.mjs`, `tests/ics.test.mjs` | Tests: `npm test` |
