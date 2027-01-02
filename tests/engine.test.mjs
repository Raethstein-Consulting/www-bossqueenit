// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSlots, isPhysical, longestGap } from '../netlify/booking-lib/engine.mjs';
import { zonedTime } from '../netlify/booking-lib/time.mjs';

const TZ = 'America/New_York';
const DATE = '2026-12-14'; // a Monday
const cfg = {
  timeZone: TZ, homeAddress: '1 Home Rd, Hometown', workDays: [1, 2, 3, 4, 5],
  dayStart: '08:30', lastMeetingEnd: '17:00', travelBeforeDayStart: false,
  prepMinutes: 10, parkingMinutes: 5, trafficPaddingPct: 0, bufferMinutes: 0,
  focusMinutes: 90, focusWindowEnd: '12:00', slotStepMinutes: 15, minNoticeHours: 12,
};
const at = (hhmm) => +zonedTime(DATE, hhmm, TZ);
const hm = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(ms);
const now = Date.parse('2026-12-01T12:00:00Z');
const drive20 = async () => 20;
const run = (o) => computeSlots({ cfg, date: DATE, events: [], now, drive: drive20, ...o }).then((s) => s.map((x) => hm(x.start)));
const ev = (s, e, location = null) => ({ start: at(s), end: at(e), location, title: 'x' });

test('time zone conversion', () => {
  assert.equal(new Date(at('08:30')).toISOString(), '2026-12-14T13:30:00.000Z');
});

test('weekend has no slots', async () => {
  assert.deepEqual(await computeSlots({ cfg, date: '2026-12-13', events: [], mode: 'online', durationMin: 30, now, drive: drive20 }), []);
});

test('online 30 min on an empty day: 8:30 to 16:30', async () => {
  const s = await run({ mode: 'online', durationMin: 30 });
  assert.equal(s[0], '08:30');
  assert.equal(s.at(-1), '16:30');
  assert.equal(s.length, 33);
});

test('online 60 min cannot split the morning into two short gaps', async () => {
  const s = await run({ mode: 'online', durationMin: 60 });
  assert.ok(s.includes('09:30'));
  assert.ok(!s.includes('09:45')); // leaves 75 + 75, no 90-minute block
  assert.ok(s.includes('10:00'));
  assert.equal(s.at(-1), '16:00'); // ends by 5pm
});

test('in person from home: first slot leaves room for prep + drive + parking after 8:30', async () => {
  const s = await run({ mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave' });
  assert.equal(s[0], '09:15'); // 8:30 + 10 + 20 + 5 = 9:05, next slot on the grid
});

test('in person around an existing in-person appointment', async () => {
  const events = [ev('13:00', '14:00', '100 Main St, Town')];
  const s = await run({ mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave', events });
  assert.ok(s.includes('11:45')); // ends 12:15, must leave for Main St by 12:25
  assert.ok(!s.includes('12:00')); // ends 12:30, too late to reach 1pm appointment
  assert.ok(!s.includes('14:15')); // can't start travelling before 2pm appointment ends
  assert.ok(!s.includes('14:30')); // 14:00 + 35 min = 14:35
  assert.ok(s.includes('14:45'));
});

test('online meetings cannot sit in the drive window before an in-person appointment', async () => {
  const events = [ev('13:00', '14:00', '100 Main St, Town')];
  const s = await run({ mode: 'online', durationMin: 30, events });
  assert.ok(s.includes('11:45'));
  assert.ok(!s.includes('12:00')); // overlaps 12:25-13:00 travel window
  assert.ok(!s.includes('12:30'));
  assert.ok(!s.includes('14:00')); // she's driving home 14:00-14:20
  assert.ok(s.includes('14:30'));
});

test('after the last in-person stop, the drive home must be free', async () => {
  const events = [ev('15:00', '16:00')]; // online meeting at 3pm
  const s = await run({ mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave', events });
  assert.ok(s.includes('14:00')); // ends 14:30, home by 14:50
  assert.ok(!s.includes('14:15')); // home by 15:05 would overlap the 3pm call
});

test('in person after an in-person stop goes there directly, not via home', async () => {
  const events = [ev('13:00', '14:00', '100 Main St, Town')];
  const s = await computeSlots({ cfg, date: DATE, events, now, drive: drive20, mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave' });
  const first = s.find((x) => x.start >= at('14:00'));
  assert.equal(hm(first.start), '14:45'); // 14:00 + 35 min lead -> 14:35 -> 14:45 (not blocked by a drive home)
  assert.equal(first.from, '100 Main St, Town');
  assert.equal(first.after.kind, 'home');
  assert.equal(first.prev.location, '100 Main St, Town');
});

test('drive starts from the last in-person location, not home', async () => {
  const calls = [];
  const drive = async (from, to) => { calls.push(from); return 20; };
  const events = [ev('09:00', '10:00', '100 Main St, Town')];
  await computeSlots({ cfg, date: DATE, events, now, drive, mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave' });
  assert.ok(calls.includes('100 Main St, Town'));
});

test('video links are not treated as addresses', () => {
  assert.equal(isPhysical('https://us02web.zoom.us/j/123'), false);
  assert.equal(isPhysical('Microsoft Teams Meeting'), false);
  assert.equal(isPhysical('Google Meet'), false);
  assert.equal(isPhysical('Phone call'), false);
  assert.equal(isPhysical('1200 Peachtree St NE, Atlanta, GA'), true);
});

test('longest gap helper', () => {
  assert.equal(longestGap([[at('09:00'), at('10:00')]], at('08:30'), at('12:00')), 120);
});

test('when the morning has no focus block left, bookings cannot shrink it further', async () => {
  const events = [ev('09:00', '10:30'), ev('11:15', '12:00')];
  const s = await run({ mode: 'online', durationMin: 30, events });
  assert.ok(!s.includes('10:30')); // would cut the longest morning gap from 45 to 30 min
  assert.ok(s.includes('08:30')); // the 45-min gap survives
  assert.ok(s.includes('12:00'));
});

test('a Focus block on the calendar satisfies the focus rule, so client time stays bookable', async () => {
  const events = [{ ...ev('09:00', '10:30'), title: '🎯 Focus: ClickUp Tasks' }];
  const s = await run({ mode: 'online', durationMin: 30, events });
  assert.ok(!s.includes('09:00')); // the focus block itself is busy
  assert.ok(s.includes('10:30')); // client time right after is open
  assert.ok(s.includes('11:00'));
});

test('with a long gap after a stop she goes home first, so the next trip starts from home', async () => {
  const events = [ev('09:00', '10:00', '100 Main St, Town')];
  const s = await computeSlots({ cfg, date: DATE, events, now, drive: drive20, mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave' });
  const near = s.find((x) => x.start === at('14:00'));
  assert.equal(near.from, cfg.homeAddress); // 4 hours after the 9am stop
  assert.equal(near.prev, null);
});

test('the drive home after a stop blocks online meetings', async () => {
  const events = [ev('13:00', '14:00', '100 Main St, Town')];
  const s = await run({ mode: 'online', durationMin: 30, events });
  assert.ok(!s.includes('14:00'));
  assert.ok(s.includes('14:30'));
});

test('every booking function declares its URL path or schedule', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const dir = new URL('../netlify/functions/', import.meta.url);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.mjs'))) {
    assert.match(readFileSync(new URL(f, dir), 'utf8'), /export const config = \{ (path: '\/api\/(booking|bookus)\/|schedule: ')/, f);
  }
});
