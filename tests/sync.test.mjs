import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSync, copyDescription, SYNC_MARK } from '../netlify/booking-lib/sync.mjs';
import { fromGoogle, listGoogleSource } from '../netlify/booking-lib/sync-sources.mjs';
import { parseGoogleCalendars } from '../netlify/booking-lib/config.mjs';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const H = 3_600_000;
const cfg = (over = {}) => ({
  timeZone: 'America/New_York',
  sync: { enabled: true, daysAhead: 60, visibility: 'private', maxWritesPerRun: 40, ...over },
});

const ev = (key, startH, extra = {}) => ({
  key, uid: `${key}@src`, summary: `Meeting ${key}`, description: 'Agenda', location: 'Room 1', links: [],
  organizer: { name: 'Boss', email: 'boss@client.com' }, attendees: [{ name: 'Al', email: 'al@client.com', status: 'accepted' }],
  startMs: NOW + startH * H, endMs: NOW + (startH + 1) * H, allDay: false, busy: true, cancelled: false, declined: false, ...extra,
});

function fakeTarget(initial = []) {
  const cal = new Map(initial.map((e) => [e.id, structuredClone(e)]));
  const log = [];
  let n = 0;
  return {
    cal, log,
    listTarget: async () => [...cal.values()],
    create: async (body) => { const id = `c${++n}`; log.push(['create', body.summary]); cal.set(id, { id, ...structuredClone(body) }); },
    update: async (id, body) => { log.push(['update', body.summary]); cal.set(id, { id, ...structuredClone(body) }); },
    remove: async (id) => { log.push(['remove', cal.get(id)?.summary]); cal.delete(id); },
  };
}
const api = (target, sources) => ({ ...target, sources });
const src = (label, events) => ({ label, list: async () => events });

test('copies new events with the sync note, busy, private, no reminders, no guests', async () => {
  const t = fakeTarget();
  const done = await runSync(cfg(), api(t, [src('ocean@amcrawfordinc.com', [ev('a', 2)])]), NOW);
  assert.equal(done.created, 1);
  const copy = [...t.cal.values()][0];
  assert.equal(copy.summary, 'Meeting a');
  assert.ok(copy.description.startsWith(`${SYNC_MARK} from ocean@amcrawfordinc.com.`));
  assert.match(copy.description, /Organizer: Boss <boss@client.com>/);
  assert.match(copy.description, /Guests: Al <al@client.com> \(accepted\)/);
  assert.match(copy.description, /Agenda$/);
  assert.equal(copy.transparency, 'opaque');
  assert.equal(copy.visibility, 'private');
  assert.deepEqual(copy.reminders, { useDefault: false });
  assert.equal(copy.attendees, undefined, 'nobody is invited');
  assert.equal(copy.extendedProperties.private.aiwwSync, '1');
});

test('second run changes nothing; edits update; deletions remove', async () => {
  const t = fakeTarget();
  const events = [ev('a', 2), ev('b', 5)];
  const s = src('feed', events);
  await runSync(cfg(), api(t, [s]), NOW);
  t.log.length = 0;
  let done = await runSync(cfg(), api(t, [s]), NOW);
  assert.deepEqual(t.log, []);
  assert.equal(done.created + done.updated + done.removed, 0);

  events[0] = ev('a', 3, { summary: 'Meeting a (moved)' });
  events.pop();
  done = await runSync(cfg(), api(t, [s]), NOW);
  assert.deepEqual(t.log, [['update', 'Meeting a (moved)'], ['remove', 'Meeting b']]);
  assert.equal(t.cal.size, 1);
});

test('skips cancelled, declined, "Canceled:" titles, copies of copies, and meetings already on the calendar', async () => {
  const own = { id: 'own', iCalUID: 'd@src', summary: 'Invite already here', status: 'confirmed' };
  const t = fakeTarget([own]);
  const done = await runSync(cfg(), api(t, [src('feed', [
    ev('a', 1, { cancelled: true }),
    ev('b', 2, { declined: true }),
    ev('c', 3, { summary: 'Canceled: Lunch' }),
    ev('d', 4),
    ev('e', 5, { description: `${SYNC_MARK} from somewhere. ...` }),
    ev('f', 6),
  ])]), NOW);
  assert.equal(done.created, 1);
  assert.deepEqual(t.log, [['create', 'Meeting f']]);
});

test('the same meeting on two source calendars is copied once', async () => {
  const t = fakeTarget();
  await runSync(cfg(), api(t, [src('one', [ev('a', 2)]), src('two', [ev('a', 2)])]), NOW);
  assert.equal(t.cal.size, 1);
});

test('a source that fails keeps its copies; other sources still sync', async () => {
  const t = fakeTarget();
  await runSync(cfg(), api(t, [src('one', [ev('a', 2)]), src('two', [ev('b', 3)])]), NOW);
  const broken = { label: 'one', list: async () => { const e = new Error('x'); e.diag = 'feed_500'; throw e; } };
  const done = await runSync(cfg(), api(t, [broken, src('two', [ev('b', 3), ev('c', 4)])]), NOW);
  assert.deepEqual(done.sourceErrors, ['1:feed_500']);
  assert.equal(done.removed, 0);
  assert.equal(t.cal.size, 3);
});

test('copies of a source no longer listed are left alone', async () => {
  const t = fakeTarget();
  await runSync(cfg(), api(t, [src('one', [ev('a', 2)])]), NOW);
  const done = await runSync(cfg(), api(t, [src('two', [])]), NOW);
  assert.equal(done.removed, 0);
  assert.equal(t.cal.size, 1);
});

test('dry run writes nothing and reports the plan', async () => {
  const t = fakeTarget();
  const done = await runSync(cfg({ enabled: false }), api(t, [src('one', [ev('a', 2), ev('b', 3)])]), NOW);
  assert.deepEqual(t.log, []);
  assert.equal(done.dryRun, true);
  assert.deepEqual(done.planned, { created: 2, updated: 0, removed: 0 });
});

test('writes per run are capped, soonest first, and the rest follow next run', async () => {
  const t = fakeTarget();
  const events = [ev('late', 9), ev('soon', 1), ev('mid', 5)];
  let done = await runSync(cfg({ maxWritesPerRun: 2 }), api(t, [src('one', events)]), NOW);
  assert.deepEqual(t.log, [['create', 'Meeting soon'], ['create', 'Meeting mid']]);
  assert.equal(done.pending, 1);
  done = await runSync(cfg({ maxWritesPerRun: 2 }), api(t, [src('one', events)]), NOW);
  assert.equal(done.created, 1);
  assert.equal(t.cal.size, 3);
});

test('all-day and free events copy as all-day and free', async () => {
  const t = fakeTarget();
  await runSync(cfg(), api(t, [src('one', [ev('x', 0, { allDay: true, startDate: '2026-12-25', endDate: '2026-12-26', busy: false })])]), NOW);
  const copy = [...t.cal.values()][0];
  assert.deepEqual(copy.start, { date: '2026-12-25' });
  assert.equal(copy.transparency, 'transparent');
});

test('HTML descriptions keep their formatting', () => {
  const d = copyDescription({ ...ev('a', 1), source: 'x', description: '<p>Hi <b>there</b></p>' });
  assert.match(d, /^Synced by AI Wing Woman from x\..*<br>Organizer: Boss &lt;boss@client.com&gt;.*<hr><p>Hi <b>there<\/b><\/p>$/s);
});

test('Google events: join link, declined, working-location entries', () => {
  const g = fromGoogle({
    id: 'g1', iCalUID: 'u1', status: 'confirmed', summary: 'Sync', start: { dateTime: '2026-12-09T15:00:00Z' }, end: { dateTime: '2026-12-09T16:00:00Z' },
    hangoutLink: 'https://meet.google.com/abc', attendees: [{ email: 'ocean@amcrawfordinc.com', self: true, responseStatus: 'declined' }, { email: 'room@x', resource: true }],
  });
  assert.deepEqual(g.links, ['https://meet.google.com/abc']);
  assert.equal(g.declined, true);
  assert.equal(g.attendees.length, 1, 'rooms are left out');
  assert.equal(fromGoogle({ id: 'w', eventType: 'workingLocation', start: { date: '2026-12-09' }, end: { date: '2026-12-10' } }).cancelled, true);
});

const httpErr = (status) => Object.assign(new Error(`HTTP ${status}`), { status, diag: `calendar_${status}` });

test('Google source shared as free/busy only: busy blocks with no details', async () => {
  const deps = {
    listEvents: async () => { throw httpErr(404); },
    freeBusy: async (_c, ids) => ({ [ids[0]]: { busy: [{ start: '2026-12-17T14:00:00Z', end: '2026-12-17T15:30:00Z' }] } }),
  };
  const out = await listGoogleSource(cfg(), 'ocean@amcrawfordinc.com', 'AMCrawford', 0, 1, deps);
  assert.equal(out.length, 1);
  assert.equal(out[0].summary, 'Busy (AMCrawford)');
  assert.equal(out[0].endMs - out[0].startMs, 90 * 60_000);
  assert.equal(out[0].busy, true);
  const t = fakeTarget();
  await runSync(cfg(), api(t, [{ label: 'ocean@amcrawfordinc.com', list: async () => out }]), NOW);
  const copy = [...t.cal.values()][0];
  assert.match(copy.description, /^Synced by AI Wing Woman from ocean@amcrawfordinc.com\./);
});

test('Google source not shared at all: clear error code, nothing removed', async () => {
  const deps = {
    listEvents: async () => { throw httpErr(404); },
    freeBusy: async (_c, ids) => ({ [ids[0]]: { errors: [{ reason: 'notFound' }], busy: [] } }),
  };
  await assert.rejects(listGoogleSource(cfg(), 'x@y.com', 'x', 0, 1, deps), (e) => e.diag === 'google_not_shared');
  const other = { listEvents: async () => { throw httpErr(500); }, freeBusy: async () => ({}) };
  await assert.rejects(listGoogleSource(cfg(), 'x@y.com', 'x', 0, 1, other), (e) => e.diag === 'google_500');
});

test('Google calendar setting with optional labels', () => {
  assert.deepEqual(parseGoogleCalendars('AMCrawford=ocean@amcrawfordinc.com, other@x.com'), {
    googleCalendars: ['ocean@amcrawfordinc.com', 'other@x.com'],
    googleLabels: { 'ocean@amcrawfordinc.com': 'AMCrawford' },
  });
});
