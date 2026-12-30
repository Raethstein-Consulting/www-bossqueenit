# Book Us (proof of concept)

Find a meeting time for you and a group. Each person shares **free/busy only**; Book Us suggests the times
everyone is free inside the rules you set (length, days of the week, hours, date range).

- Organizer page: `/bookus/` (sign in with Google; only emails in `BOOKUS_ORGANIZERS` can create groups)
- Invite page: `/bookus/join/?g=<group>&k=<invite key>` (no account needed)
- API: `/api/bookus/*`, one Netlify Function (`netlify/functions/bookus-api.mjs`, routes in `netlify/bookus-lib/api.mjs`)
- Setup check: `/api/bookus/health` (lists missing settings, never secrets)

## How it works

1. Organizer signs in with Google. That also connects the organizer's own calendar (free/busy).
2. Organizer creates a meeting group: name, length, date range (up to 60 days), days, earliest start, latest end, time zone.
   If `ANTHROPIC_API_KEY` is set, a "describe it" box lets Claude fill in those settings from a sentence.
3. Organizer sends the invite link. Each person either:
   - connects Google Calendar (scope `calendar.freebusy`: busy times only, no titles, no write access), or
   - pastes a calendar link (.ics), e.g. Outlook's **Publish a calendar, "Can view when I'm busy"** link.
4. "Find times" reads everyone's busy times live and shows:
   - up to 3 options a day (spread an hour apart) when everyone is free, with an **Add to Google Calendar** link
     that pre-fills the time and guests (nothing is sent until the organizer saves it in Google Calendar),
   - all open stretches per day,
   - if nothing works for everyone, the best times with the most people free and who is busy.
   A calendar that can't be read (e.g. access revoked) is listed as "needs to reconnect" and does not block times.
   Nothing within the next 2 hours is suggested.

## Privacy and security

- Only busy start/end times are read. Google access uses `calendar.freebusy` + basic sign-in (`openid email profile`).
- Google refresh tokens and pasted calendar links are encrypted (AES-256-GCM) in Netlify Blobs (store `bookus`).
- Anyone can remove themselves from the invite page; the organizer can remove anyone. Removing revokes Google access.
- Invite links carry a random 128-bit key. Organizer actions need the signed session cookie plus an `X-BookUs` header.
- Pasted links must be public https addresses (private network addresses, redirects to them and files over 5 MB are refused).

## Setup (one time)

### 1. Google Cloud: a NEW project for Book Us

Use a separate project, not `bossqueenit-booking`: that one is "Internal" (Boss Queen IT accounts only) and must stay that way
so the booking page's token does not expire.

1. https://console.cloud.google.com/projectcreate, name it `bookus`.
2. APIs & Services > Library > enable **Google Calendar API**.
3. Google Auth Platform > Branding: app name `Book Us`, support email, developer contact. Add the home page
   `https://bossqueenit.com` (and a privacy policy link when you have one).
4. Audience: user type **External**. Then either
   - keep it in **Testing** and add each tester's Gmail under Test users (max 100; their access expires after 7 days, then they reconnect), or
   - click **Publish app** (recommended for the trial): anyone can connect, Google shows an "unverified app" warning
     (Advanced > Go to ...), and Google allows 100 people in total until the app is verified.
5. Data access: add scopes `openid`, `.../auth/userinfo.email`, `.../auth/userinfo.profile`, `.../auth/calendar.freebusy`.
6. Clients > Create client > **Web application**. Authorized redirect URIs:
   - `https://bossqueenit.com/api/bookus/auth/callback`
   - `https://www.bossqueenit.com/api/bookus/auth/callback`
   - the deploy preview, e.g. `https://deploy-preview-<PR number>--bossqueenit.netlify.app/api/bookus/auth/callback`
7. Copy the Client ID and Client secret.

### 2. Netlify environment variables (Project configuration > Environment variables)

Only three are required: the two Google values and `BOOKUS_ORGANIZERS`.

| Name | Value |
|---|---|
| `BOOKUS_GOOGLE_CLIENT_ID` | from step 1.7 |
| `BOOKUS_GOOGLE_CLIENT_SECRET` | from step 1.7 (mark as secret) |
| `BOOKUS_SECRET` | optional: if not set, the app makes one on first use and keeps it in the Blobs store `bookus-keys`. Setting or changing it later disconnects everyone. |
| `BOOKUS_ORGANIZERS` | `ocean@bossqueenit.com` (comma-separate more organizers) |
| `ANTHROPIC_API_KEY` | optional: turns on the "describe it" box |
| `BOOKUS_AI_MODEL` | optional: defaults to `claude-opus-5-6` |
| `BOOKUS_BASE_URL` | optional: force one site address for Google redirects |

Give the values to all deploy contexts (Production and Deploy Previews), then redeploy.

### 3. Check

Open `/api/bookus/health`: `"missing": []` and `"storage": "ok"` means ready.

## Limits of this proof of concept

- Google: reads the person's main calendar only. Microsoft 365 / Outlook: via a published busy-only link (no Microsoft sign-in yet).
- Up to 50 people per group, 60-day range, 15-minute steps for short meetings and 30-minute steps otherwise.
- Selling it to other businesses needs: Google OAuth verification (sensitive scope: privacy policy, demo video, domain check),
  a Microsoft Entra app for Outlook sign-in, terms of service, and per-customer accounts instead of the `BOOKUS_ORGANIZERS` list.
- The API is plain JSON, so a future mobile app can reuse it.

## Tests

`npm test` (fake Google, no network). `tests/bookus.test.mjs` covers the time finder, the rules, encryption,
calendar-link safety checks, the Claude helper (fake client) and full sign-in / invite / suggest flows.
