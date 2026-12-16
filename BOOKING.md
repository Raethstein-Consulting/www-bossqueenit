# Travel-aware booking page

Clients pick a meeting type, online or in person, a day, and a time. In-person times account for
10 min prep + live-traffic drive time from wherever Ocean was last (home at the start of the day)
+ 5 min parking, and make sure she can still reach her next in-person appointment.

Page: `/book` · API: `/api/booking/availability`, `/api/booking/create` (Netlify Functions, no npm packages).

## Rules it enforces
- Mon to Fri, first meeting from 8:30, every meeting ends by 5:00 pm. Drive time also starts no earlier than 8:30.
- In person: the prep + drive + parking window before the meeting must be free.
- In person: after the meeting, there must be time to drive to the next in-person event (+ parking + prep), or, if nothing follows within 90 minutes, to drive home without running into another meeting.
- Stops more than 90 minutes apart: she goes home in between. Closer stops: she drives straight from one to the next.
- The drive home after a stop is blocked for online meetings too.
- Calendar addresses with no city (e.g. "1200 SW 6th St") get ", Gainesville, FL" added.
- Online: can't land in the drive window before an existing in-person event.
- A booking can't break up the 90-minute focus block before noon. Events with "Focus" in the title count as that focus time.
- Free ("transparent") events, declined events, and all-day events don't block time. Reclaim habits marked free stay bookable.
- Events whose location is a Zoom/Teams/Meet link or "phone" are treated as online; anything else in Location is treated as an address.
- 12 hours minimum notice, 30 days ahead.
- In-person bookings add 🚗 blocks on Ocean's calendar: "Prep + drive" before the meeting, and "Drive home" or "Prep + drive: next appointment" after it. Earlier 🚗 blocks the page made are moved or removed when a new booking changes the route. 🚗 events never count as busy; the page recalculates travel from addresses.
- Task/habit blocks (description contains "Habit block placed by AI Wing Woman") don't stop a booking. If a booking or its
  travel lands on one, the task moves to the nearest open time the same day, between 8:30 and 5:30, without breaking the
  90-minute focus block. A time is only offered when every task it pushes out still fits that day. Required tasks
  ("Required" or "Apply to 10 jobs") get first pick. Focus blocks never move. The moved task's notes say where it was and why.
- The client's name, email, phone, address and notes go in the meeting notes.
- Each client is saved to Google Contacts (or an existing contact with that email is updated), with the meeting details at the top of the contact's notes. If Contacts fails, the booking still goes through.

All of these are environment variables (see `netlify/booking-lib/config.mjs`).

## Protection
- Every field is cleaned and checked on the server (the page does the same, but only the server counts).
  Phone: digits, `+`, `-`, spaces and parentheses only. Names: letters, spaces, `. ' , -`. Meeting place: an address,
  landmark or business name (letters, numbers, `. , # & ' ( ) / -`). Notes: up to 1,000 characters, no HTML.
- Rate limits per visitor (by a one-way hash of their IP; raw IPs are never stored), kept in Netlify Blobs:
  1 booking per 2 minutes, 5 bookings per 24 hours, 60 availability checks per hour. A failed attempt
  (e.g. the time was just taken) doesn't start the 2-minute wait. If Blobs is unreachable, bookings still go through.
- `/api/booking/health` runs read-only setup checks and returns only ok/error codes.

## Cancellations
Every 10 minutes, `booking-cleanup` looks at upcoming bookings. When Ocean deletes a booked meeting, Ocean declines it,
or the client declines it, the meeting and its 🚗 blocks are removed, quietly (no emails). A drive block the booking
had replaced (the previous client's drive home, or the old drive to the next appointment) is put back.
Tasks the booking moved go back to their old time if it is still in the future and free; otherwise they stay where they are.
- Bookings are tagged with hidden private event properties; ones made before this feature aren't, so clean those up by hand.
- Netlify runs scheduled functions on the live site only, not on deploy previews. To run it at once:
  Netlify > Logs & metrics > Functions > booking-cleanup > Run now.
- Drive times of the other meetings that day aren't recalculated.

## Files
| Path | What it is |
|---|---|
| `book/index.html` | The booking page |
| `netlify/functions/booking-availability.mjs` | Returns open times |
| `netlify/functions/booking-create.mjs` | Re-checks the time, creates the calendar event and invite |
| `netlify/booking-lib/engine.mjs` | The scheduling rules |
| `netlify/booking-lib/google.mjs` | Google Calendar + Routes API calls |
| `tests/*.test.mjs` | Tests: `npm test` |
| `netlify/booking-lib/sanitize.mjs`, `ratelimit.mjs` | Input checks and rate limits |
| `netlify/functions/booking-cleanup.mjs`, `booking-lib/cleanup.mjs` | Removes cancelled bookings and their drive blocks |
| `scripts/get-google-refresh-token.sh` | One-time Google sign-in helper (zsh + curl) |
| `netlify/functions/calendar-sync.mjs` and `booking-lib/sync*.mjs`, `ics.mjs` | Copies other calendars into this one: see `CALENDAR-SYNC.md` |

## Netlify environment variables
| Name | Example | Required |
|---|---|---|
| `GOOGLE_CLIENT_ID` | from Google Cloud OAuth client | yes |
| `GOOGLE_CLIENT_SECRET` | from Google Cloud OAuth client | yes |
| `GOOGLE_REFRESH_TOKEN` | from the helper script | yes |
| `GOOGLE_MAPS_SERVER_KEY` | Maps key restricted to Routes API | yes |
| `BOOKING_HOME_ADDRESS` | your home street address | yes |
| `BOOKING_CALENDAR_IDS` | `ocean@bossqueenit.com,admin@bossqueenit.com` (first one gets bookings) | yes |
| `BOOKING_MEETING_TYPES` | JSON list of `{id,label,minutes,modes}` | no |
| `BOOKING_ONLINE_LINK` | Zoom room URL; blank = Google Meet | no |
| `BOOKING_DEFAULT_CITY` | `Gainesville, FL` (default) | no |
| `BOOKING_GO_HOME_GAP_MINUTES` | `90` (default) | no |
| `BOOKING_SAVE_CONTACTS` | `true` (default); `false` turns Contacts off | no |
| `BOOKING_BLOCKED_DATES` | `2026-12-24,2026-12-25,2027-01-01` (days off) | no |
| `BOOKING_IGNORE_TITLE_PREFIXES` | `🚌|😎` (ignore Reclaim buffers while both run) | no |
| `BOOKING_BUFFER_MINUTES`, `BOOKING_TRAFFIC_PADDING_PCT`, `BOOKING_MIN_NOTICE_HOURS`, `BOOKING_HORIZON_DAYS` | tuning | no |

Mark the Google values as secrets in Netlify.

## Cost
Traffic-aware drive times bill as Routes API "Compute Routes Pro": 5,000 free per month, then $10 per 1,000
(checked 2026-12-04). Each in-person availability check makes a handful of calls (cached per 30-minute
departure window). Set a daily quota on the Routes API in Google Cloud so abuse can't run up a bill.

After adding or changing environment variables, redeploy (Netlify: Deploys > Trigger deploy) so the functions pick them up.

## Google Contacts setup
Saving contacts needs the People API and the Contacts permission on the refresh token:
1. Google Cloud > APIs & Services > Library: enable **People API**.
2. Get a new refresh token with `scripts/get-google-refresh-token.sh` (it asks for Calendar and Contacts).
3. Replace `GOOGLE_REFRESH_TOKEN` in Netlify and redeploy.

## bookme.bossqueenit.com
`_redirects` serves the booking page at the root of bookme.bossqueenit.com. bossqueenit.com's DNS is Netlify DNS,
so adding the domain in Netlify (Domain management > Add a domain alias) creates the DNS record and HTTPS certificate.
