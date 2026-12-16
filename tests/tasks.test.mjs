// Moving task/habit blocks out of the way of a new booking.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSlots } from '../netlify/booking-lib/engine.mjs';
import { zonedTime } from '../netlify/booking-lib/time.mjs';
import { movedTask } from '../netlify/booking-lib/tasks.mjs';
import { runCleanup, meetingTag } from '../netlify/booking-lib/cleanup.mjs';

const TZ = 'America/New_York';
const DATE = '2026-12-14'; // a Monday
const cfg = {
  timeZone: TZ, homeAddress: '1 Home Rd, Hometown', workDays: [1, 2, 3, 4, 5],
  dayStart: '08:30', lastMeetingEnd: '17:00', travelBeforeDayStart: false,
  prepMinutes: 10, parkingMinutes: 5, trafficPaddingPct: 0, bufferMinutes: 0,
  focusMinutes: 90, focusWindowEnd: '12:00', slotStepMinutes: 15, minNoticeHours: 12,
  taskDayStart: '08:30', taskDayEnd: '17:30', horizonDays: 30,
};
const at = (hhmm) => +zonedTime(DATE, hhmm, TZ);
const hm = (ms) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(ms);
const now = Date.parse('2026-12-01T12:00:00Z');
const drive20 = async () => 20;
const slots = (o) => computeSlots({ cfg, date: DATE, now, drive: drive20, ...o });
const fixed = (s, e, title = 'Meeting', location = null) => ({ start: at(s), end: at(e), title, location });
const task = (s, e, title, required = false) => ({ start: at(s), end: at(e), title, id: title, calId: 'primary', movable: true, required });

// A busy morning: 8:30-10:00 focus, so the focus rule is already satisfied.
const focus = { start: at('08:30'), end: at('10:00'), title: '🎯 Focus: ClickUp Tasks', movable: true, id: 'f' };

test('a booking can land on a task; the task moves to the nearest open time', async () => {
  const events = [focus, fixed('10:00', '12:00'), task('13:00', '14:00', 'Lunch'), fixed('14:00', '17:30')];
  const s = await slots({ events, mode: 'online', durationMin: 30 });
  const one = s.find((x) => hm(x.start) === '13:00');
  assert.ok(one, '1:00 is offered even though Lunch is there');
  assert.equal(one.moves.length, 1);
  assert.equal(hm(one.moves[0].newStart), '12:00'); // 12:00 is nearer than 13:30 (both 60 min away; earlier wins)
  assert.equal(hm(one.moves[0].newEnd), '13:00');
});

test('no time is offered if a pushed-out task has nowhere to go that day', async () => {
  const events = [focus, fixed('10:00', '13:00'), task('13:00', '14:00', 'Lunch'), fixed('14:00', '17:30')];
  const s = await slots({ events, mode: 'online', durationMin: 30 });
  assert.ok(!s.some((x) => hm(x.start) === '13:00'));
  assert.ok(!s.some((x) => hm(x.start) === '13:30'));
});

test('required tasks get first pick of the open time', async () => {
  const events = [
    focus, fixed('10:00', '15:00'),
    task('15:00', '15:45', 'Coursiv'), task('15:45', '16:30', 'Apply to 10 jobs', true),
    fixed('16:30', '17:00'),
  ];
  // A 60-min booking at 15:15 pushes both out; only 17:00-17:30 + nothing else is open -> no room.
  let s = await slots({ events, mode: 'online', durationMin: 60 });
  assert.ok(!s.some((x) => hm(x.start) === '15:15'));
  // With 45 open minutes at 17:00-17:45 (task day ends 17:45), Apply fits, Coursiv doesn't -> still not offered.
  s = await slots({ events, mode: 'online', durationMin: 60, cfg: { ...cfg, taskDayEnd: '17:45' } });
  assert.ok(!s.some((x) => hm(x.start) === '15:15'));
  // A 30-min booking at 15:00 pushes only Coursiv, which moves to 17:00.
  s = await slots({ events, mode: 'online', durationMin: 30, cfg: { ...cfg, taskDayEnd: '17:45' } });
  const m = s.find((x) => hm(x.start) === '15:00');
  assert.ok(m);
  assert.deepEqual(m.moves.map((x) => [x.title, hm(x.newStart)]), [['Coursiv', '17:00']]);
});

test('focus blocks never move and still block bookings', async () => {
  const events = [focus, fixed('10:00', '17:30')];
  const s = await slots({ events, mode: 'online', durationMin: 30 });
  assert.equal(s.length, 0);
});

test('tasks are not moved into the morning focus time', async () => {
  // No focus event; 8:30-10:00 is the only 90-min morning gap.
  const events = [fixed('10:00', '13:00'), task('13:00', '14:00', 'Lunch'), fixed('14:00', '17:30')];
  const s = await slots({ events, mode: 'online', durationMin: 30 });
  assert.ok(!s.some((x) => hm(x.start) === '13:00')); // Lunch would have to break the focus gap
});

test('in person: travel time also pushes tasks aside', async () => {
  const events = [focus, fixed('10:00', '12:00'), task('12:00', '13:00', 'Lunch'), fixed('15:30', '17:30')];
  const s = await slots({ events, mode: 'inperson', durationMin: 30, clientAddress: '50 Client Ave' });
  // 13:15 meeting: leave 12:40, drive home 13:45-14:05. Lunch (12-13) overlaps the drive -> moves.
  const m = s.find((x) => hm(x.start) === '13:15');
  assert.ok(m);
  assert.equal(m.moves[0].title, 'Lunch');
  assert.equal(hm(m.moves[0].newStart), '14:05'); // first free hour after the drive home
});

test('slots with no tasks in the way move nothing', async () => {
  const events = [focus, task('16:00', '16:30', 'Coursiv')];
  const s = await slots({ events, mode: 'online', durationMin: 30 });
  assert.deepEqual(s.find((x) => hm(x.start) === '13:00').moves, []);
});

test('moved task keeps its notes, says why, and remembers where it was', () => {
  const m = { start: at('12:00'), end: at('13:00'), newStart: at('14:00'), newEnd: at('15:00'), description: 'Habit block placed by AI Wing Woman.\nMoved by the booking page from 11:00 AM to make room for Bo.' };
  const body = movedTask(cfg, m, 'Ann Lee', 'm1');
  assert.equal(body.description, 'Habit block placed by AI Wing Woman.\nMoved by the booking page from 12:00 PM to make room for Ann Lee.');
  assert.equal(body.extendedProperties.private.bookmeFor, 'm1');
  assert.deepEqual(JSON.parse(body.extendedProperties.private.bookmeMovedFrom), { a: at('12:00'), b: at('13:00') });
});

test('cancelled booking: moved task goes back if its old time is free', async () => {
  const body = movedTask(cfg, { start: at('12:00'), end: at('13:00'), newStart: at('14:00'), newEnd: at('15:00'), description: 'Habit block placed by AI Wing Woman.' }, 'Ann', 'm1');
  const cal = new Map([['lunch', { id: 'lunch', status: 'confirmed', ...body }]]);
  const api = (free) => ({
    listTagged: async () => [...cal.values()],
    getEvent: async () => null, // m1 was deleted
    deleteEvent: async () => {}, createEvent: async () => {},
    updateEvent: async (id, patch) => { cal.set(id, { ...cal.get(id), ...patch }); },
    isFree: async () => free,
  });
  const done = await runCleanup(cfg, api(true), now);
  assert.equal(done.tasksMovedBack, 1);
  const l = cal.get('lunch');
  assert.equal(new Date(l.start.dateTime).getTime(), at('12:00'));
  assert.equal(l.description, 'Habit block placed by AI Wing Woman.');
  assert.equal(l.extendedProperties.private.bookme, '');
});

test('cancelled booking: task stays put if its old time is taken now', async () => {
  const body = movedTask(cfg, { start: at('12:00'), end: at('13:00'), newStart: at('14:00'), newEnd: at('15:00') }, 'Ann', 'm1');
  const cal = new Map([['lunch', { id: 'lunch', status: 'confirmed', ...body }]]);
  const done = await runCleanup(cfg, {
    listTagged: async () => [...cal.values()], getEvent: async () => null,
    deleteEvent: async () => {}, createEvent: async () => {},
    updateEvent: async (id, patch) => { cal.set(id, { ...cal.get(id), ...patch }); },
    isFree: async () => false,
  }, now);
  assert.equal(done.tasksMovedBack, 0);
  assert.equal(new Date(cal.get('lunch').start.dateTime).getTime(), at('14:00'));
});
