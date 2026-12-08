import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventsInRange, resolveTz, parseRrule, expandWall } from '../netlify/booking-lib/ics.mjs';
import { parseFeeds } from '../netlify/booking-lib/config.mjs';

const TZ = 'America/New_York';
const ics = (body) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTIMEZONE\r\nTZID:Eastern Standard Time\r\nBEGIN:STANDARD\r\nDTSTART:16010101T020000\r\nTZOFFSETFROM:-0400\r\nTZOFFSETTO:-0500\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\n${body.replace(/^\n+|\s+$/g, '').split('\n').map((l) => l.replace(/^ {4}/, '')).join('\r\n')}\r\nEND:VCALENDAR\r\n`;
const iso = (ms) => new Date(ms).toISOString();
const MIN = Date.parse('2026-12-01T00:00:00Z');
const MAX = Date.parse('2027-04-01T00:00:00Z');

test('time zone names: IANA, Windows and Outlook display names', () => {
  assert.equal(resolveTz('America/Chicago', TZ), 'America/Chicago');
  assert.equal(resolveTz('Eastern Standard Time', 'UTC'), 'America/New_York');
  assert.equal(resolveTz('(UTC-08:00) Pacific Time (US & Canada)', TZ), 'America/Los_Angeles');
  assert.equal(resolveTz('Made Up Zone', TZ), TZ);
});

test('single event: Windows TZID, folded line, escaped text, attendees, free/busy', () => {
  const out = eventsInRange(ics(`
    BEGIN:VEVENT
    UID:one
    SUMMARY:Board meeting\\, Q1
    DESCRIPTION:Line 1\\nLine 2 that is fol
     ded
    LOCATION:123 Main St
    DTSTART;TZID=Eastern Standard Time:20261210T140000
    DTEND;TZID=Eastern Standard Time:20261210T153000
    ORGANIZER;CN=Chair:mailto:chair@example.org
    ATTENDEE;CN="Doe, Jan";PARTSTAT=ACCEPTED:mailto:jan@example.org
    X-MICROSOFT-CDO-BUSYSTATUS:BUSY
    BEGIN:VALARM
    TRIGGER:-PT15M
    DESCRIPTION:Reminder
    END:VALARM
    END:VEVENT
    BEGIN:VEVENT
    UID:free
    SUMMARY:Optional
    DTSTART:20261211T150000Z
    DURATION:PT45M
    X-MICROSOFT-CDO-BUSYSTATUS:FREE
    END:VEVENT
  `), MIN, MAX, TZ);
  assert.equal(out.length, 2);
  const a = out.find((e) => e.uid === 'one');
  assert.equal(a.summary, 'Board meeting, Q1');
  assert.equal(a.description, 'Line 1\nLine 2 that is folded');
  assert.equal(iso(a.startMs), '2026-12-10T19:00:00.000Z');
  assert.equal(iso(a.endMs), '2026-12-10T20:30:00.000Z');
  assert.deepEqual(a.organizer, { name: 'Chair', email: 'chair@example.org' });
  assert.deepEqual(a.attendees, [{ name: 'Doe, Jan', email: 'jan@example.org', status: 'accepted' }]);
  assert.equal(a.busy, true);
  const b = out.find((e) => e.uid === 'free');
  assert.equal(b.busy, false);
  assert.equal(b.endMs - b.startMs, 45 * 60_000);
});

test('weekly series: EXDATE, moved and cancelled occurrences, across daylight saving', () => {
  const out = eventsInRange(ics(`
    BEGIN:VEVENT
    UID:weekly
    SUMMARY:Standup
    DTSTART;TZID=Eastern Standard Time:20261130T100000
    DTEND;TZID=Eastern Standard Time:20261130T103000
    RRULE:FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270318T035959Z
    EXDATE;TZID=Eastern Standard Time:20261209T100000
    END:VEVENT
    BEGIN:VEVENT
    UID:weekly
    RECURRENCE-ID;TZID=Eastern Standard Time:20261214T100000
    SUMMARY:Standup (moved)
    DTSTART;TZID=Eastern Standard Time:20261214T140000
    DTEND;TZID=Eastern Standard Time:20261214T143000
    END:VEVENT
    BEGIN:VEVENT
    UID:weekly
    RECURRENCE-ID;TZID=Eastern Standard Time:20261216T100000
    STATUS:CANCELLED
    DTSTART;TZID=Eastern Standard Time:20261216T100000
    DTEND;TZID=Eastern Standard Time:20261216T103000
    END:VEVENT
  `), MIN, MAX, TZ);
  const starts = out.map((e) => iso(e.startMs)).sort();
  assert.ok(starts.includes('2026-12-02T15:00:00.000Z'));
  assert.ok(!starts.includes('2026-12-09T15:00:00.000Z'), 'EXDATE removed');
  assert.ok(starts.includes('2026-12-14T19:00:00.000Z'), 'moved occurrence at its new time');
  assert.ok(!starts.includes('2026-12-14T15:00:00.000Z'), 'not also at the old time');
  assert.ok(!starts.some((s) => s.startsWith('2026-12-16')), 'cancelled occurrence dropped');
  assert.ok(starts.includes('2027-03-15T14:00:00.000Z'), '10am EDT after the clocks change');
  assert.ok(!starts.some((s) => s >= '2027-03-18'), 'UNTIL respected');
  const moved = out.find((e) => iso(e.startMs) === '2026-12-14T19:00:00.000Z');
  assert.equal(moved.summary, 'Standup (moved)');
  assert.equal(moved.key, 'weekly|2026-12-14T15:00:00.000Z', 'key stays tied to the original time');
});

test('monthly rules: 2nd Tuesday via BYSETPOS, last Friday, COUNT', () => {
  const out = eventsInRange(ics(`
    BEGIN:VEVENT
    UID:m1
    DTSTART;TZID=America/New_York:20261110T090000
    DTEND;TZID=America/New_York:20261110T100000
    RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2
    END:VEVENT
    BEGIN:VEVENT
    UID:m2
    DTSTART;TZID=America/New_York:20261127T120000
    DTEND;TZID=America/New_York:20261127T130000
    RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3
    END:VEVENT
  `), MIN, MAX, TZ);
  const days = (uid) => out.filter((e) => e.uid === uid).map((e) => iso(e.startMs).slice(0, 10)).sort();
  assert.deepEqual(days('m1'), ['2026-12-08', '2027-01-12', '2027-02-09', '2027-03-09']);
  assert.deepEqual(days('m2'), ['2026-12-25', '2027-01-29'], 'COUNT=3 includes the November one');
});

test('all-day events and yearly rules', () => {
  const out = eventsInRange(ics(`
    BEGIN:VEVENT
    UID:xmas
    SUMMARY:Office closed
    DTSTART;VALUE=DATE:20251225
    DTEND;VALUE=DATE:20251226
    RRULE:FREQ=YEARLY
    END:VEVENT
  `), MIN, MAX, TZ);
  assert.equal(out.length, 1);
  assert.equal(out[0].allDay, true);
  assert.equal(out[0].startDate, '2026-12-25');
  assert.equal(out[0].endDate, '2026-12-26');
});

test('daily rule with interval, and events outside the window are left out', () => {
  const rule = parseRrule('FREQ=DAILY;INTERVAL=2;COUNT=4');
  const start = Date.UTC(2026, 11, 1, 9);
  const walls = expandWall(start, rule, Date.UTC(2027, 0, 1), null);
  assert.deepEqual(walls.map((w) => new Date(w).toISOString().slice(0, 10)), ['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07']);
  const out = eventsInRange(ics(`
    BEGIN:VEVENT
    UID:old
    DTSTART:20250101T150000Z
    DTEND:20250101T160000Z
    END:VEVENT
  `), MIN, MAX, TZ);
  assert.equal(out.length, 0);
});

test('feed setting: labels, plain links, webcal', () => {
  assert.deepEqual(parseFeeds('Gainesville Pride=https://outlook.office365.com/owa/calendar/a@b.org/x/calendar.ics'), [
    { label: 'Gainesville Pride', url: 'https://outlook.office365.com/owa/calendar/a@b.org/x/calendar.ics' },
  ]);
  const two = parseFeeds('https://calendar.google.com/calendar/ical/x/private-y/basic.ics,\nOther = webcal://example.com/c.ics');
  assert.equal(two.length, 2);
  assert.equal(two[0].label, 'calendar feed 1 (calendar.google.com)');
  assert.deepEqual(two[1], { label: 'Other', url: 'webcal://example.com/c.ics' });
});
