import test from 'node:test';
import assert from 'node:assert/strict';
import { findTimes, mergeBusy, calendarLink } from '../netlify/bookus-lib/finder.mjs';
import { validateConstraints, describeConstraints, InputError } from '../netlify/bookus-lib/constraints.mjs';
import { sign, verify, encrypt, decrypt } from '../netlify/bookus-lib/crypto.mjs';
import { checkFeedUrl, isPrivateAddress, busyFromIcs, downloadFeed, FeedError } from '../netlify/bookus-lib/feeds.mjs';
import { createApi } from '../netlify/bookus-lib/api.mjs';
import { memoryStore } from '../netlify/bookus-lib/store.mjs';
import { parseRequest } from '../netlify/bookus-lib/ai.mjs';
import { zonedTime } from '../netlify/booking-lib/time.mjs';

const TZ = 'America/New_York';
const NOW = Date.parse('2027-01-04T13:00:00Z'); // Mon Jan 4 2027, 8:00 AM Eastern
const at = (date, hhmm) => zonedTime(date, hhmm, TZ).getTime();
const SECRET = 'x'.repeat(40);

const C = { timeZone: TZ, durationMin: 60, dateFrom: '2027-01-05', dateTo: '2027-01-08', days: [1, 2, 3, 4, 5], windowStart: '10:00', windowEnd: '16:00' };

// ---------- engine ----------

test('mergeBusy joins overlapping blocks', () => {
  assert.deepEqual(mergeBusy([{ start: 5, end: 8 }, { start: 1, end: 3 }, { start: 2, end: 6 }]), [{ start: 1, end: 8 }]);
});

test('finds times when everyone is free, inside the window and allowed days only', () => {
  const people = [
    { pid: 'a', name: 'Ann', busy: [{ start: at('2027-01-05', '10:00'), end: at('2027-01-05', '13:00') }] },
    { pid: 'b', name: 'Bo', busy: [{ start: at('2027-01-05', '14:00'), end: at('2027-01-05', '15:00') }] },
  ];
  const r = findTimes({ ...C, dateTo: '2027-01-05' }, people, NOW);
  const starts = r.perfect.map((s) => s.start);
  assert.ok(starts.includes(at('2027-01-05', '13:00')));
  assert.ok(!starts.includes(at('2027-01-05', '13:30')), '13:30-14:30 hits Bo');
  assert.ok(starts.includes(at('2027-01-05', '15:00')));
  for (const s of r.perfect) {
    assert.ok(s.start >= at('2027-01-05', '10:00') && s.end <= at('2027-01-05', '16:00'));
  }
  // windows: 13:00-14:00 and 15:00-16:00
  assert.deepEqual(r.windows.map((w) => [w.start, w.end]), [
    [at('2027-01-05', '13:00'), at('2027-01-05', '14:00')],
    [at('2027-01-05', '15:00'), at('2027-01-05', '16:00')],
  ]);
});

test('weekends only skips weekdays', () => {
  const r = findTimes({ ...C, dateFrom: '2027-01-05', dateTo: '2027-01-11', days: [0, 6] }, [{ pid: 'a', name: 'A', busy: [] }], NOW);
  const dates = new Set(r.perfect.map((s) => s.date));
  assert.deepEqual([...dates].sort(), ['2027-01-09', '2027-01-10']);
});

test('spreads suggestions out: at most 3 a day, an hour apart', () => {
  const r = findTimes({ ...C, dateTo: '2027-01-05' }, [{ pid: 'a', name: 'A', busy: [] }], NOW);
  assert.equal(r.perfect.length, 3);
  assert.ok(r.perfect[1].start - r.perfect[0].start >= 3600000);
});

test('when nobody overlaps, offers the best partial times and names who is busy', () => {
  const allDay = (d) => ({ start: at(d, '00:00'), end: at(d, '23:59') });
  const people = [
    { pid: 'a', name: 'Ann', busy: [] },
    { pid: 'b', name: 'Bo', busy: [] },
    { pid: 'c', name: 'Cy', busy: ['2027-01-05', '2027-01-06'].map(allDay) },
  ];
  const r = findTimes({ ...C, dateTo: '2027-01-06' }, people, NOW);
  assert.equal(r.perfect.length, 0);
  assert.ok(r.partial.length > 0);
  assert.equal(r.partial[0].freeCount, 2);
  assert.deepEqual(r.partial[0].busy, ['Cy']);
});

test('a calendar that could not be read does not block times, and is reported', () => {
  const r = findTimes({ ...C, dateTo: '2027-01-05' }, [{ pid: 'a', name: 'A', busy: [] }, { pid: 'b', name: 'B', error: 'reconnect' }], NOW);
  assert.ok(r.perfect.length > 0);
  assert.deepEqual(r.unknown, [{ pid: 'b', name: 'B', error: 'reconnect' }]);
});

test('never suggests a time in the next two hours', () => {
  const now = at('2027-01-05', '10:30');
  const r = findTimes({ ...C, dateTo: '2027-01-05' }, [{ pid: 'a', name: 'A', busy: [] }], now);
  assert.ok(r.perfect.every((s) => s.start >= now + 2 * 3600000));
});

test('handles the daylight saving change (Mar 14 2027)', () => {
  const r = findTimes({ ...C, dateFrom: '2027-03-15', dateTo: '2027-03-15', days: [1] }, [{ pid: 'a', name: 'A', busy: [] }], NOW);
  assert.equal(new Date(r.perfect[0].start).toISOString(), '2027-03-15T14:00:00.000Z'); // 10 AM EDT
});

test('calendarLink fills title, times and guests', () => {
  const u = new URL(calendarLink({ title: 'Plan', start: Date.parse('2027-01-05T15:00:00Z'), end: Date.parse('2027-01-05T16:00:00Z'), guests: ['a@x.com', 'b@y.com'] }));
  assert.equal(u.searchParams.get('dates'), '20270105T150000Z/20270105T160000Z');
  assert.equal(u.searchParams.get('add'), 'a@x.com,b@y.com');
});

// ---------- restrictions ----------

test('validateConstraints accepts good input and rejects bad', () => {
  assert.deepEqual(validateConstraints(C, NOW), C);
  assert.throws(() => validateConstraints({ ...C, windowEnd: '10:30' }, NOW), /shorter than the meeting/);
  assert.throws(() => validateConstraints({ ...C, days: [] }, NOW), /at least one day/);
  assert.throws(() => validateConstraints({ ...C, dateTo: '2027-06-01' }, NOW), /60 days/);
  assert.throws(() => validateConstraints({ ...C, timeZone: 'Mars/Base' }, NOW), /time zone/);
  assert.throws(() => validateConstraints({ ...C, dateFrom: '2026-12-01', dateTo: '2026-12-02' }, NOW), /already over/);
});

test('describeConstraints reads naturally', () => {
  assert.equal(describeConstraints(C), 'Weekdays, 10:00 AM to 4:00 PM, Jan 5 to Jan 8, 60 min');
});

// ---------- crypto ----------

test('signed values and encryption round-trip, and tampering fails', () => {
  const t = sign(SECRET, { a: 1, exp: NOW + 1000 });
  assert.deepEqual(verify(SECRET, t, NOW), { a: 1, exp: NOW + 1000 });
  assert.equal(verify(SECRET, t, NOW + 2000), null);
  assert.equal(verify(SECRET, t.slice(0, -2) + 'AA', NOW), null);
  assert.equal(verify('y'.repeat(40), t, NOW), null);
  const e = encrypt(SECRET, 'refresh-token');
  assert.notEqual(e, 'refresh-token');
  assert.equal(decrypt(SECRET, e), 'refresh-token');
  assert.throws(() => sign('short', {}), /32 characters/);
});

// ---------- calendar links (.ics) ----------

test('checkFeedUrl allows public https/webcal links only', () => {
  assert.equal(checkFeedUrl('webcal://outlook.office365.com/owa/calendar/x/reachcalendar.ics'), 'https://outlook.office365.com/owa/calendar/x/reachcalendar.ics');
  for (const bad of ['http://example.com/a.ics', 'https://localhost/a.ics', 'https://127.0.0.1/a.ics', 'https://[::1]/a.ics', 'https://user:pw@example.com/a.ics', 'https://intranet/a.ics', 'nonsense']) {
    assert.throws(() => checkFeedUrl(bad), FeedError, bad);
  }
  assert.ok(isPrivateAddress('10.1.2.3') && isPrivateAddress('169.254.169.254') && isPrivateAddress('::ffff:192.168.1.1'));
  assert.ok(!isPrivateAddress('52.96.1.1'));
});

test('downloadFeed refuses a host that resolves to a private address, and private redirects', async () => {
  const ics = 'BEGIN:VCALENDAR\nEND:VCALENDAR';
  await assert.rejects(
    downloadFeed('https://evil.example.com/a.ics', { resolve: async () => [{ address: '10.0.0.5' }], fetchImpl: async () => new Response(ics) }),
    /public calendar link/
  );
  await assert.rejects(
    downloadFeed('https://ok.example.com/a.ics', {
      resolve: async () => [{ address: '52.1.1.1' }],
      fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/x' } }),
    }),
    /public calendar link/
  );
  const text = await downloadFeed('https://ok.example.com/a.ics', { resolve: async () => [{ address: '52.1.1.1' }], fetchImpl: async () => new Response(ics) });
  assert.equal(text, ics);
});

test('busyFromIcs keeps busy events and skips free ones', () => {
  const ics = [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT', 'UID:1', 'DTSTART:20270105T150000Z', 'DTEND:20270105T160000Z', 'SUMMARY:Busy', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:2', 'DTSTART:20270105T170000Z', 'DTEND:20270105T180000Z', 'TRANSP:TRANSPARENT', 'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
  assert.deepEqual(busyFromIcs(ics, Date.parse('2027-01-05T00:00:00Z'), Date.parse('2027-01-06T00:00:00Z'), TZ), [
    { start: Date.parse('2027-01-05T15:00:00Z'), end: Date.parse('2027-01-05T16:00:00Z') },
  ]);
});

// ---------- AI helper (fake client, no network) ----------

test('parseRequest turns the model reply into checked settings', async () => {
  let sent;
  const client = {
    beta: {
      messages: {
        create: async (req) => {
          sent = req;
          return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...C, timeZone: undefined, days: [0, 6], summary: 'Weekends' }) }] };
        },
      },
    },
  };
  const r = await parseRequest({ ANTHROPIC_API_KEY: 'k' }, 'weekends instead', C, NOW, client);
  assert.deepEqual(r.constraints.days, [0, 6]);
  assert.equal(r.constraints.timeZone, TZ);
  assert.equal(sent.model, 'claude-opus-5-6');
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.match(sent.messages[0].content, /Today is Mon 2027-01-04/);
  const bad = { beta: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ ...C, days: [], summary: '' }) }] }) } } };
  await assert.rejects(parseRequest({ ANTHROPIC_API_KEY: 'k' }, 'x', C, NOW, bad), InputError);
});

// ---------- API flows with fake Google ----------

function harness() {
  const store = memoryStore();
  const revoked = [];
  const busyByToken = {
    'rt-ocean': [{ start: at('2027-01-05', '10:00'), end: at('2027-01-05', '12:00') }],
    'rt-sam': [{ start: at('2027-01-05', '12:00'), end: at('2027-01-05', '13:00') }],
  };
  const users = {
    'code-ocean': { email: 'ocean@bossqueenit.com', name: 'Ocean', refreshToken: 'rt-ocean' },
    'code-sam': { email: 'sam@example.com', name: 'Sam', refreshToken: 'rt-sam' },
    'code-eve': { email: 'eve@example.com', name: 'Eve', refreshToken: 'rt-eve' },
    'code-noscope': { email: 'nos@example.com', name: 'No', refreshToken: 'rt-nos', scopes: ['openid', 'email'] },
  };
  const google = {
    exchangeCode: async ({ code }) => {
      const u = users[code];
      return { ...u, scopes: u.scopes || ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/calendar.freebusy'] };
    },
    refreshAccess: async ({ refreshToken }) => {
      if (refreshToken === 'rt-revoked') {
        const e = new Error('x');
        e.diag = 'token_invalid_grant';
        throw e;
      }
      return `at-${refreshToken}`;
    },
    freeBusy: async (access) => busyByToken[access.slice(3)] || [],
    revoke: async (t) => revoked.push(t),
  };
  const feedText = ['BEGIN:VCALENDAR', 'BEGIN:VEVENT', 'UID:f1', `DTSTART:20270105T200000Z`, `DTEND:20270105T210000Z`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const feeds = { downloadFeed: async () => feedText, busyFromIcs };
  const env = { BOOKUS_GOOGLE_CLIENT_ID: 'cid', BOOKUS_GOOGLE_CLIENT_SECRET: 'cs', BOOKUS_SECRET: SECRET, BOOKUS_ORGANIZERS: 'ocean@bossqueenit.com' };
  const api = createApi({ env, store, google, feeds, ai: { parseRequest: async () => ({ constraints: C, summary: 'ok' }) }, now: () => NOW });
  let jar = {};
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { cookie: Object.entries(jar).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('; '), ...extraHeaders };
    if (body) headers['content-type'] = 'application/json';
    const res = await api(new Request(`https://bossqueenit.com${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }));
    for (const sc of res.headers.getSetCookie?.() || []) {
      const [kv] = sc.split(';');
      const [k, v] = kv.split('=');
      if (/Max-Age=0/.test(sc)) delete jar[k];
      else jar[k] = decodeURIComponent(v);
    }
    return res;
  };
  // Simulates the full Google round trip for a code.
  const googleLogin = async (startPath, code) => {
    const start = await call('GET', startPath);
    assert.equal(start.status, 302);
    const state = new URL(start.headers.get('location')).searchParams.get('state');
    return call('GET', `/api/bookus/auth/callback?state=${encodeURIComponent(state)}&code=${code}`);
  };
  return { store, revoked, call, googleLogin, jar: () => jar, clearJar: () => (jar = {}) };
}

const M = { 'x-bookus': '1' };

test('full flow: organizer signs in, creates a group, two people join, times exclude everyone\'s busy times', async () => {
  const h = harness();
  let r = await h.call('GET', '/api/bookus/me');
  assert.equal((await r.json()).signedIn, false);

  r = await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-ocean');
  assert.equal(r.headers.get('location'), '/bookus/?signedin=1');
  r = await h.call('GET', '/api/bookus/me');
  const me = await r.json();
  assert.equal(me.signedIn, true);
  assert.equal(me.calendarConnected, true);

  r = await h.call('POST', '/api/bookus/groups', { title: 'Board prep', constraints: { ...C, dateTo: '2027-01-05' } });
  assert.equal(r.status, 403, 'mutations need the X-BookUs header');
  r = await h.call('POST', '/api/bookus/groups', { title: 'Board prep', constraints: { ...C, dateTo: '2027-01-05' } }, M);
  assert.equal(r.status, 201);
  const { id } = await r.json();
  r = await h.call('GET', `/api/bookus/groups/${id}`);
  const detail = await r.json();
  const invite = new URL(detail.inviteUrl);
  const g = invite.searchParams.get('g');
  const k = invite.searchParams.get('k');

  // Invitee page works without signing in, and does not leak the organizer's email.
  const orgCookies = { ...h.jar() };
  h.clearJar();
  r = await h.call('GET', `/api/bookus/invite?g=${g}&k=${k}`);
  const inv = await r.json();
  assert.equal(inv.title, 'Board prep');
  assert.ok(!JSON.stringify(inv).includes('ocean@'));
  r = await h.call('GET', `/api/bookus/invite?g=${g}&k=wrong`);
  assert.equal(r.status, 404);

  // Sam joins with Google.
  r = await h.googleLogin(`/api/bookus/auth/google?as=guest&g=${g}&k=${k}`, 'code-sam');
  const loc = r.headers.get('location');
  assert.match(loc, /^\/bookus\/join\/\?g=.+&joined=1#pid=.+&rk=.+$/);
  assert.equal(h.jar().bookus_s, undefined, 'guests get no session');
  // Sam connecting again does not create a duplicate.
  await h.googleLogin(`/api/bookus/auth/google?as=guest&g=${g}&k=${k}`, 'code-sam');

  // Pat joins with an Outlook busy-only link.
  r = await h.call('POST', '/api/bookus/invite/feed', { g, k, name: 'Pat', email: 'pat@example.org', url: 'https://outlook.office365.com/owa/calendar/abc/reachcalendar.ics' });
  assert.equal(r.status, 201);

  // Saved secrets are encrypted at rest.
  for (const [key, val] of h.store._map) {
    if (key.startsWith('people/') || key.startsWith('organizers/')) {
      assert.ok(!val.includes('rt-'), `${key} has a plain token`);
      assert.ok(!val.includes('outlook.office365.com'), `${key} has a plain link`);
    }
  }

  Object.assign(h.jar(), orgCookies);
  r = await h.call('GET', `/api/bookus/groups/${id}`);
  const d2 = await r.json();
  assert.deepEqual(d2.people.map((p) => p.name).sort(), ['Pat', 'Sam']);

  r = await h.call('GET', `/api/bookus/groups/${id}/suggest`);
  const s = await r.json();
  assert.equal(s.checked, 3);
  // Ocean busy 10-12, Sam 12-1, Pat 3-4 ET (20:00Z): only 1-2 PM and 2-3 PM fit an hour.
  assert.deepEqual(s.perfect.map((x) => new Date(x.start).toISOString()), ['2027-01-05T18:00:00.000Z', '2027-01-05T19:00:00.000Z']);
  assert.deepEqual(s.guests.sort(), ['pat@example.org', 'sam@example.com']);
});

test('only approved organizers can sign in; others are turned away and their access revoked', async () => {
  const h = harness();
  const r = await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-eve');
  assert.equal(r.headers.get('location'), '/bookus/?error=notallowed');
  assert.deepEqual(h.revoked, ['rt-eve']);
  assert.equal(h.jar().bookus_s, undefined);
  assert.equal((await h.call('GET', '/api/bookus/groups')).status, 401);
});

test('a guest who unticks the calendar box is told, and nothing is saved', async () => {
  const h = harness();
  await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-ocean');
  const { id } = await (await h.call('POST', '/api/bookus/groups', { title: 'T', constraints: C }, M)).json();
  const inv = new URL((await (await h.call('GET', `/api/bookus/groups/${id}`)).json()).inviteUrl);
  const r = await h.googleLogin(`/api/bookus/auth/google?as=guest&g=${inv.searchParams.get('g')}&k=${inv.searchParams.get('k')}`, 'code-noscope');
  assert.match(r.headers.get('location'), /error=noscope/);
  assert.equal([...h.store._map.keys()].filter((key) => key.startsWith('people/')).length, 0);
});

test('OAuth callback with a forged or replayed state is refused', async () => {
  const h = harness();
  const forged = sign(SECRET, { as: 'organizer', n: 'abc', exp: NOW + 60000 });
  const r = await h.call('GET', `/api/bookus/auth/callback?state=${encodeURIComponent(forged)}&code=code-ocean`);
  assert.equal(r.headers.get('location'), '/bookus/?error=expired');
});

test('a person can remove themselves; their Google access is revoked', async () => {
  const h = harness();
  await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-ocean');
  const { id } = await (await h.call('POST', '/api/bookus/groups', { title: 'T', constraints: C }, M)).json();
  const inv = new URL((await (await h.call('GET', `/api/bookus/groups/${id}`)).json()).inviteUrl);
  const g = inv.searchParams.get('g');
  const k = inv.searchParams.get('k');
  const loc = (await h.googleLogin(`/api/bookus/auth/google?as=guest&g=${g}&k=${k}`, 'code-sam')).headers.get('location');
  const frag = new URLSearchParams(loc.split('#')[1]);
  assert.equal((await h.call('POST', '/api/bookus/invite/leave', { g, pid: frag.get('pid'), removeKey: 'nope' })).status, 404);
  assert.equal((await h.call('POST', '/api/bookus/invite/leave', { g, pid: frag.get('pid'), removeKey: frag.get('rk') })).status, 200);
  assert.ok(h.revoked.includes('rt-sam'));
  const people = (await (await h.call('GET', `/api/bookus/groups/${id}`)).json()).people;
  assert.equal(people.length, 0);
});

test('a revoked Google connection is flagged "reconnect" and does not block times', async () => {
  const h = harness();
  await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-ocean');
  const { id } = await (await h.call('POST', '/api/bookus/groups', { title: 'T', constraints: { ...C, dateTo: '2027-01-05' } }, M)).json();
  await h.store.setJSON(`people/${id}/zz`, { pid: 'zz', gid: id, name: 'Lee', email: 'lee@x.com', kind: 'google', secret: encrypt(SECRET, 'rt-revoked'), removeKey: 'r', joinedAt: NOW });
  const s = await (await h.call('GET', `/api/bookus/groups/${id}/suggest`)).json();
  assert.deepEqual(s.unknown, [{ pid: 'zz', name: 'Lee', error: 'reconnect' }]);
  assert.ok(s.perfect.length > 0);
  const people = (await (await h.call('GET', `/api/bookus/groups/${id}`)).json()).people;
  assert.equal(people[0].status, 'reconnect');
});

test('organizers cannot see or change each other\'s groups', async () => {
  const h = harness();
  await h.googleLogin('/api/bookus/auth/google?as=organizer', 'code-ocean');
  const { id } = await (await h.call('POST', '/api/bookus/groups', { title: 'T', constraints: C }, M)).json();
  // A second approved organizer
  const grp = JSON.parse(h.store._map.get(`groups/${id}`));
  grp.organizer.email = 'someone-else@bossqueenit.com';
  await h.store.setJSON(`groups/${id}`, grp);
  assert.equal((await h.call('GET', `/api/bookus/groups/${id}`)).status, 404);
  assert.equal((await h.call('DELETE', `/api/bookus/groups/${id}`, null, M)).status, 404);
});

test('health reports missing settings without secrets', async () => {
  const api = createApi({ env: {}, store: memoryStore(), google: {}, feeds: {}, ai: {} });
  const r = await api(new Request('https://bossqueenit.com/api/bookus/health'));
  assert.equal(r.status, 503);
  const body = await r.json();
  assert.ok(body.missing.includes('BOOKUS_SECRET'));
  assert.equal(body.ai, 'off');
});

test('appSecret: env wins; otherwise one secret is made once and reused', async () => {
  const { appSecret } = await import('../netlify/bookus-lib/store.mjs');
  assert.equal(await appSecret({ BOOKUS_SECRET: 'from-env' }, memoryStore()), 'from-env');
  const ks = memoryStore();
  const a = await appSecret({}, ks);
  assert.ok(a.length >= 60);
  assert.equal(await appSecret({}, ks), a);
});
