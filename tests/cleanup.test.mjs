import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCleanup, travelTag, meetingTag, isDeclined, snapshot } from '../netlify/booking-lib/cleanup.mjs';

const cfg = { timeZone: 'America/New_York', horizonDays: 30 };
const NOW = Date.parse('2026-12-08T12:00:00Z');
const H = 3_600_000;

function fakeCalendar(events) {
  const cal = new Map(events.map((e) => [e.id, structuredClone(e)]));
  const log = [];
  let n = 0;
  return {
    cal, log,
    listTagged: async () => [...cal.values()].filter((e) => e.extendedProperties?.private?.bookme === '1'),
    getEvent: async (id) => cal.get(id) || null,
    deleteEvent: async (id) => { log.push(['delete', id]); cal.delete(id); },
    updateEvent: async (id, patch) => { log.push(['update', id]); Object.assign(cal.get(id), patch); },
    createEvent: async (body) => { const id = `new${++n}`; log.push(['create', id]); cal.set(id, { id, ...body }); },
  };
}
const meeting = (id, attendees = [{ email: 'c@example.com', responseStatus: 'needsAction' }]) =>
  ({ id, status: 'confirmed', attendees, extendedProperties: meetingTag() });
const travel = (id, owner, extra) => ({ id, status: 'confirmed', summary: `🚗 ${id}`, extendedProperties: travelTag(owner, extra) });

test('isDeclined: Ocean declines, or every guest declines', () => {
  assert.equal(isDeclined({ attendees: [{ self: true, responseStatus: 'declined' }] }), true);
  assert.equal(isDeclined({ attendees: [{ email: 'c', responseStatus: 'declined' }] }), true);
  assert.equal(isDeclined({ attendees: [{ email: 'c', responseStatus: 'accepted' }] }), false);
  assert.equal(isDeclined({ attendees: [] }), false);
});

test('nothing happens while the booking stands', async () => {
  const api = fakeCalendar([meeting('m1'), travel('t1', 'm1'), travel('t2', 'm1')]);
  const done = await runCleanup(cfg, api, NOW);
  assert.deepEqual(api.log, []);
  assert.deepEqual(done, { meetingsRemoved: 0, blocksRemoved: 0, blocksRestored: 0, tasksMovedBack: 0 });
});

test('client declines: meeting and its drive blocks are removed', async () => {
  const api = fakeCalendar([meeting('m1', [{ email: 'c', responseStatus: 'declined' }]), travel('t1', 'm1'), travel('t2', 'm1'), meeting('m2'), travel('t3', 'm2')]);
  await runCleanup(cfg, api, NOW);
  assert.deepEqual([...api.cal.keys()].sort(), ['m2', 't3']);
});

test('Ocean declines an online booking: meeting removed', async () => {
  const api = fakeCalendar([meeting('m1', [{ self: true, responseStatus: 'declined' }, { email: 'c', responseStatus: 'accepted' }])]);
  await runCleanup(cfg, api, NOW);
  assert.equal(api.cal.has('m1'), false);
});

test('Ocean deletes the meeting: blocks go, the previous stop gets its drive home back', async () => {
  const oldHome = { title: '🚗 Drive home from Ann', start: NOW + 2 * H, end: NOW + 2.5 * H, description: '30 min drive home.', owner: 'm0' };
  const api = fakeCalendar([
    meeting('m0'),
    travel('t1', 'm1', { restoreHome: oldHome }), // m1's prep block replaced Ann's drive home
    travel('t2', 'm1'),
  ]);
  const done = await runCleanup(cfg, api, NOW); // m1 is not on the calendar any more
  assert.equal(api.cal.has('t1'), false);
  assert.equal(api.cal.has('t2'), false);
  const back = api.cal.get('new1');
  assert.equal(back.summary, '🚗 Drive home from Ann');
  assert.equal(back.extendedProperties.private.bookmeFor, 'm0');
  assert.deepEqual(done, { meetingsRemoved: 0, blocksRemoved: 2, blocksRestored: 1, tasksMovedBack: 0 });
});

test('deleted meeting that had re-routed the drive to the next stop: old drive is put back', async () => {
  const before = { title: '🚗 Prep + drive: Lily pickup', start: NOW + 3 * H, end: NOW + 3.5 * H, description: 'from Ann', owner: 'm0' };
  const api = fakeCalendar([meeting('m0'), travel('t9', 'm1', { restorePrev: before })]);
  await runCleanup(cfg, api, NOW);
  const t = api.cal.get('t9');
  assert.equal(t.extendedProperties.private.bookmeFor, 'm0');
  assert.match(t.description, /from Ann/);
});

test('no restore onto a booking that is itself cancelled', async () => {
  const oldHome = { title: '🚗 Drive home from Ann', start: NOW + 2 * H, end: NOW + 2.5 * H, owner: 'm0' };
  const api = fakeCalendar([
    meeting('m0', [{ email: 'a', responseStatus: 'declined' }]),
    travel('t0', 'm0'),
    travel('t1', 'm1', { restoreHome: oldHome }),
  ]);
  await runCleanup(cfg, api, NOW);
  assert.deepEqual([...api.cal.keys()], []);
});

test('snapshot fits in one tag value', () => {
  const s = snapshot({ title: 'x'.repeat(400), start: 1, end: 2, description: 'y'.repeat(2000), owner: 'abc' });
  assert.ok(s.length <= 1024);
});
