// Book Us API: every /api/bookus/* request lands here (see netlify/functions/bookus-api.mjs).
// Written as createApi(deps) so tests can swap Google, the store and the clock for fakes.
import { sign, verify, encrypt, decrypt, randomId, hashKey, safeEqual } from './crypto.mjs';
import { validateConstraints, defaultConstraints, describeConstraints, cleanText, InputError } from './constraints.mjs';
import { findTimes } from './finder.mjs';
import { groupKey, personKey, organizerKey, listPeople } from './store.mjs';
import { authUrl, SCOPES } from './google.mjs';
import { FeedError, checkFeedUrl } from './feeds.mjs';
import { aiEnabled } from './ai.mjs';

const DAY_MS = 86400000;
const SESSION_DAYS = 30;
const MAX_PEOPLE = 50;
const MAX_GROUPS = 200;
const FREEBUSY_SCOPE = SCOPES[3];

class HttpError extends Error {
  constructor(status, message, diag) {
    super(message);
    this.status = status;
    this.diag = diag;
  }
}

const json = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

const redirect = (location, cookies = []) => {
  const h = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};

function cookies(req) {
  const out = {};
  for (const part of (req.headers.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookie(name, value, { maxAge, path = '/', secure = true } = {}) {
  return `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${maxAge !== undefined ? `; Max-Age=${maxAge}` : ''}`;
}

export function missingSettings(env) {
  const need = ['BOOKUS_GOOGLE_CLIENT_ID', 'BOOKUS_GOOGLE_CLIENT_SECRET', 'BOOKUS_SECRET', 'BOOKUS_ORGANIZERS'];
  const missing = need.filter((k) => !env[k]);
  if (env.BOOKUS_SECRET && env.BOOKUS_SECRET.length < 32) missing.push('BOOKUS_SECRET (needs 32+ characters)');
  return missing;
}

export function createApi(deps) {
  const { env, store, google, feeds, ai } = deps;
  const now = deps.now || (() => Date.now());
  const organizers = () => String(env.BOOKUS_ORGANIZERS || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const origin = (req) => (env.BOOKUS_BASE_URL || new URL(req.url).origin).replace(/\/$/, '');
  const isSecure = (req) => new URL(req.url).protocol === 'https:';
  const g = () => ({ clientId: env.BOOKUS_GOOGLE_CLIENT_ID, clientSecret: env.BOOKUS_GOOGLE_CLIENT_SECRET });

  function session(req) {
    const s = verify(env.BOOKUS_SECRET, cookies(req).bookus_s, now());
    return s && organizers().includes(String(s.email).toLowerCase()) ? s : null;
  }

  function requireOrganizer(req) {
    const s = session(req);
    if (!s) throw new HttpError(401, 'Please sign in again.');
    // A custom header can't be sent cross-site without CORS approval, which blocks forged form posts.
    if (req.method !== 'GET' && req.headers.get('x-bookus') !== '1') throw new HttpError(403, 'Request blocked.');
    return s;
  }

  async function loadGroup(gid) {
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(String(gid))) throw new HttpError(404, 'That group was not found.');
    const grp = await store.get(groupKey(gid), { type: 'json' });
    if (!grp) throw new HttpError(404, 'That group was not found. It may have been deleted.');
    return grp;
  }

  async function ownedGroup(s, gid) {
    const grp = await loadGroup(gid);
    if (grp.organizer.email.toLowerCase() !== s.email.toLowerCase()) throw new HttpError(404, 'That group was not found.');
    return grp;
  }

  async function invitedGroup(gid, key) {
    const grp = await loadGroup(gid);
    if (!safeEqual(grp.inviteKey, key)) throw new HttpError(404, 'This invite link is not valid. Ask for a new one.');
    return grp;
  }

  async function readBody(req) {
    const text = await req.text();
    if (text.length > 20000) throw new InputError('Request too large.');
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new InputError('Bad request.');
    }
  }

  const inviteUrl = (req, grp) => `${origin(req)}/bookus/join/?g=${grp.id}&k=${grp.inviteKey}`;

  function publicPerson(p) {
    return { pid: p.pid, name: p.name, email: p.email, kind: p.kind, status: p.status || 'ok', joinedAt: p.joinedAt };
  }

  // ---------- Reading busy times ----------

  async function busyForSecret(kind, secret, minMs, maxMs, tz) {
    const plain = decrypt(env.BOOKUS_SECRET, secret);
    if (kind === 'google') {
      const access = await google.refreshAccess({ ...g(), refreshToken: plain });
      return google.freeBusy(access, minMs, maxMs);
    }
    const text = await feeds.downloadFeed(plain);
    return feeds.busyFromIcs(text, minMs, maxMs, tz);
  }

  function errorCode(err) {
    if (/invalid_grant|token_400|token_401|freebusy_401|freebusy_403/.test(err.diag || '')) return 'reconnect';
    return 'unreachable';
  }

  async function gatherPeople(grp) {
    const c = grp.constraints;
    const minMs = Date.parse(`${c.dateFrom}T00:00:00Z`) - DAY_MS;
    const maxMs = Date.parse(`${c.dateTo}T00:00:00Z`) + 2 * DAY_MS;
    const people = await listPeople(store, grp.id);
    const org = await store.get(organizerKey(hashKey(grp.organizer.email)), { type: 'json' });
    const sources = [];
    if (org?.secret) sources.push({ pid: 'organizer', name: `${grp.organizer.name || 'You'} (you)`, email: grp.organizer.email, kind: 'google', secret: org.secret, isOrganizer: true });
    sources.push(...people);
    const results = await Promise.allSettled(sources.map((p) => busyForSecret(p.kind, p.secret, minMs, maxMs, c.timeZone)));
    const out = [];
    for (let i = 0; i < sources.length; i++) {
      const p = sources[i];
      const r = results[i];
      if (r.status === 'fulfilled') {
        out.push({ pid: p.pid, name: p.name, busy: r.value });
        if (!p.isOrganizer && p.status === 'reconnect') await store.setJSON(personKey(grp.id, p.pid), { ...p, status: 'ok' });
      } else {
        const code = errorCode(r.reason);
        console.error('Book Us: could not read a calendar', r.reason?.diag || r.reason?.message);
        out.push({ pid: p.pid, name: p.name, error: code });
        if (!p.isOrganizer && code === 'reconnect' && p.status !== 'reconnect') await store.setJSON(personKey(grp.id, p.pid), { ...p, status: 'reconnect' });
      }
    }
    return { people: out, organizerConnected: Boolean(org?.secret) };
  }

  // ---------- Routes ----------

  async function route(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/bookus/, '').replace(/\/$/, '') || '/';
    const q = url.searchParams;
    const m = req.method;

    if (path === '/health' && m === 'GET') {
      const missing = missingSettings(env);
      let storage = 'ok';
      try {
        await store.set('health', String(now()));
      } catch {
        storage = 'unavailable';
      }
      return json(missing.length ? 503 : 200, { missing, storage, ai: aiEnabled(env) ? 'on' : 'off' });
    }

    const missing = missingSettings(env);
    if (missing.length) throw new HttpError(503, 'Book Us is still being set up.', `missing_${missing.length}`);

    if (path === '/me' && m === 'GET') {
      const s = session(req);
      if (!s) return json(200, { signedIn: false, ai: aiEnabled(env) });
      const org = await store.get(organizerKey(hashKey(s.email)), { type: 'json' });
      return json(200, { signedIn: true, email: s.email, name: s.name, ai: aiEnabled(env), calendarConnected: Boolean(org?.secret), defaults: defaultConstraints('America/New_York', now()) });
    }

    if (path === '/logout' && m === 'POST') {
      return json(200, { ok: true }, { 'Set-Cookie': cookie('bookus_s', '', { maxAge: 0, secure: isSecure(req) }) });
    }

    // Google sign-in / connect. ?as=organizer, or ?as=guest&g=<group>&k=<invite key>
    if (path === '/auth/google' && m === 'GET') {
      const as = q.get('as') === 'guest' ? 'guest' : 'organizer';
      if (as === 'guest') await invitedGroup(q.get('g'), q.get('k'));
      const nonce = randomId(16);
      const state = sign(env.BOOKUS_SECRET, { as, g: q.get('g') || null, k: q.get('k') || null, n: nonce, exp: now() + 15 * 60000 });
      const location = authUrl({ clientId: env.BOOKUS_GOOGLE_CLIENT_ID, redirectUri: `${origin(req)}/api/bookus/auth/callback`, state });
      return redirect(location, [cookie('bookus_o', nonce, { maxAge: 900, path: '/api/bookus/auth', secure: isSecure(req) })]);
    }

    if (path === '/auth/callback' && m === 'GET') return callback(req, q);

    // ----- Organizer -----
    if (path === '/parse' && m === 'POST') {
      requireOrganizer(req);
      if (!aiEnabled(env)) throw new HttpError(404, 'The plain-English helper is turned off.');
      const body = await readBody(req);
      const current = validateConstraints(body.current, now());
      try {
        return json(200, await ai.parseRequest(env, body.text, current, now()));
      } catch (err) {
        if (err instanceof InputError) throw err;
        console.error('Book Us AI helper failed', err?.diag || err?.message);
        throw new HttpError(502, "The helper couldn't read that just now. Please fill in the form instead.", err?.diag || 'ai_error');
      }
    }

    if (path === '/groups' && m === 'GET') {
      const s = requireOrganizer(req);
      const org = await store.get(organizerKey(hashKey(s.email)), { type: 'json' });
      const groups = (await Promise.all((org?.groups || []).map((id) => store.get(groupKey(id), { type: 'json' })))).filter(Boolean);
      const withCounts = await Promise.all(
        groups.map(async (grp) => ({ id: grp.id, title: grp.title, summary: describeConstraints(grp.constraints), people: (await store.list({ prefix: `people/${grp.id}/` })).blobs.length, createdAt: grp.createdAt }))
      );
      return json(200, { groups: withCounts.sort((a, b) => b.createdAt - a.createdAt) });
    }

    if (path === '/groups' && m === 'POST') {
      const s = requireOrganizer(req);
      const body = await readBody(req);
      const title = cleanText(body.title, 100);
      if (!title) throw new InputError('Give the meeting a name.');
      const constraints = validateConstraints(body.constraints, now());
      const okey = organizerKey(hashKey(s.email));
      const org = (await store.get(okey, { type: 'json' })) || { email: s.email, name: s.name, groups: [] };
      if (org.groups.length >= MAX_GROUPS) throw new InputError('You have too many groups. Delete some old ones first.');
      const grp = { id: randomId(9), inviteKey: randomId(16), title, note: cleanText(body.note, 500), organizer: { email: s.email, name: s.name }, constraints, createdAt: now(), updatedAt: now() };
      await store.setJSON(groupKey(grp.id), grp);
      org.groups = [grp.id, ...org.groups];
      await store.setJSON(okey, org);
      return json(201, { id: grp.id });
    }

    const gm = path.match(/^\/groups\/([A-Za-z0-9_-]+)(\/suggest|\/people\/([A-Za-z0-9_-]+))?$/);
    if (gm) {
      const s = requireOrganizer(req);
      const grp = await ownedGroup(s, gm[1]);
      if (!gm[2] && m === 'GET') {
        const people = await listPeople(store, grp.id);
        const org = await store.get(organizerKey(hashKey(s.email)), { type: 'json' });
        return json(200, { group: { id: grp.id, title: grp.title, note: grp.note, constraints: grp.constraints, summary: describeConstraints(grp.constraints) }, inviteUrl: inviteUrl(req, grp), people: people.map(publicPerson), calendarConnected: Boolean(org?.secret) });
      }
      if (!gm[2] && m === 'PUT') {
        const body = await readBody(req);
        const title = cleanText(body.title ?? grp.title, 100) || grp.title;
        const next = { ...grp, title, note: body.note === undefined ? grp.note : cleanText(body.note, 500), constraints: body.constraints ? validateConstraints(body.constraints, now()) : grp.constraints, updatedAt: now() };
        await store.setJSON(groupKey(grp.id), next);
        return json(200, { ok: true });
      }
      if (!gm[2] && m === 'DELETE') {
        const people = await listPeople(store, grp.id);
        for (const p of people) await removePerson(grp, p);
        await store.delete(groupKey(grp.id));
        const okey = organizerKey(hashKey(s.email));
        const org = await store.get(okey, { type: 'json' });
        if (org) await store.setJSON(okey, { ...org, groups: org.groups.filter((id) => id !== grp.id) });
        return json(200, { ok: true });
      }
      if (gm[2] === '/suggest' && m === 'GET') {
        const { people, organizerConnected } = await gatherPeople(grp);
        const result = findTimes(grp.constraints, people, now());
        const guests = (await listPeople(store, grp.id)).map((p) => p.email).filter(Boolean);
        return json(200, { ...result, timeZone: grp.constraints.timeZone, title: grp.title, guests, organizerConnected, people: people.map((p) => p.name) });
      }
      if (gm[3] && m === 'DELETE') {
        const p = await store.get(personKey(grp.id, gm[3]), { type: 'json' });
        if (p) await removePerson(grp, p);
        return json(200, { ok: true });
      }
    }

    // ----- Invitees (no account; the invite link is the key) -----
    if (path === '/invite' && m === 'GET') {
      const grp = await invitedGroup(q.get('g'), q.get('k'));
      return json(200, { title: grp.title, note: grp.note, organizerName: grp.organizer.name || 'The organizer', summary: describeConstraints(grp.constraints), timeZone: grp.constraints.timeZone });
    }

    if (path === '/invite/feed' && m === 'POST') {
      const body = await readBody(req);
      const grp = await invitedGroup(body.g, body.k);
      const name = cleanText(body.name, 80);
      const email = cleanText(body.email, 120).toLowerCase();
      if (!name) throw new InputError('Please enter your name.');
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new InputError('Please check your email address.');
      const link = checkFeedUrl(body.url);
      // Read it once now, so a broken link is caught while the person is still here.
      const c = grp.constraints;
      const text = await feeds.downloadFeed(link);
      feeds.busyFromIcs(text, Date.parse(`${c.dateFrom}T00:00:00Z`), Date.parse(`${c.dateTo}T00:00:00Z`) + DAY_MS, c.timeZone);
      const saved = await savePerson(grp, { name, email, kind: 'ics', plain: link });
      return json(201, saved);
    }

    if (path === '/invite/leave' && m === 'POST') {
      const body = await readBody(req);
      const grp = await loadGroup(body.g);
      const p = await store.get(personKey(grp.id, String(body.pid || '').replace(/[^A-Za-z0-9_-]/g, '')), { type: 'json' });
      if (!p || !safeEqual(p.removeKey, body.removeKey)) throw new HttpError(404, 'Already removed.');
      await removePerson(grp, p);
      return json(200, { ok: true });
    }

    throw new HttpError(404, 'Not found.');
  }

  async function savePerson(grp, { name, email, kind, plain }) {
    // Same email in the same group = the same person reconnecting, not a second entry.
    const pid = email ? hashKey(`${grp.id}|${email}`).slice(0, 16) : randomId(9);
    const existing = await store.get(personKey(grp.id, pid), { type: 'json' });
    if (!existing) {
      const { blobs } = await store.list({ prefix: `people/${grp.id}/` });
      if (blobs.length >= MAX_PEOPLE) throw new InputError('This group is full.');
    }
    const removeKey = existing?.removeKey || randomId(16);
    await store.setJSON(personKey(grp.id, pid), { pid, gid: grp.id, name, email, kind, secret: encrypt(env.BOOKUS_SECRET, plain), removeKey, joinedAt: existing?.joinedAt || now(), updatedAt: now(), status: 'ok' });
    return { pid, removeKey };
  }

  async function removePerson(grp, p) {
    await store.delete(personKey(grp.id, p.pid));
    if (p.kind === 'google') {
      try {
        await google.revoke(decrypt(env.BOOKUS_SECRET, p.secret));
      } catch {
        /* best effort */
      }
    }
  }

  async function callback(req, q) {
    const back = (as, grpInfo, params) => {
      const base = as === 'guest' && grpInfo ? `/bookus/join/?g=${grpInfo.g}&k=${grpInfo.k}` : '/bookus/';
      return `${base}${base.includes('?') ? '&' : '?'}${new URLSearchParams(params)}`;
    };
    const clear = cookie('bookus_o', '', { maxAge: 0, path: '/api/bookus/auth', secure: isSecure(req) });
    const st = verify(env.BOOKUS_SECRET, q.get('state'), now());
    if (!st || !safeEqual(st.n, cookies(req).bookus_o)) return redirect(back('organizer', null, { error: 'expired' }), [clear]);
    const info = { g: st.g, k: st.k };
    if (q.get('error') || !q.get('code')) return redirect(back(st.as, info, { error: 'cancelled' }), [clear]);

    let t;
    try {
      t = await google.exchangeCode({ ...g(), redirectUri: `${origin(req)}/api/bookus/auth/callback`, code: q.get('code') });
    } catch (err) {
      console.error('Book Us: Google sign-in failed', err?.diag || err?.message);
      return redirect(back(st.as, info, { error: 'google' }), [clear]);
    }
    const hasFreeBusy = t.scopes.includes(FREEBUSY_SCOPE);
    if (!t.email) return redirect(back(st.as, info, { error: 'noemail' }), [clear]);

    if (st.as === 'organizer') {
      if (!organizers().includes(t.email.toLowerCase())) {
        if (t.refreshToken) await google.revoke(t.refreshToken);
        return redirect(back('organizer', null, { error: 'notallowed' }), [clear]);
      }
      const okey = organizerKey(hashKey(t.email));
      const org = (await store.get(okey, { type: 'json' })) || { email: t.email, groups: [] };
      org.name = t.name || org.name || '';
      if (hasFreeBusy && t.refreshToken) org.secret = encrypt(env.BOOKUS_SECRET, t.refreshToken);
      org.updatedAt = now();
      await store.setJSON(okey, org);
      const sess = sign(env.BOOKUS_SECRET, { email: t.email, name: org.name, exp: now() + SESSION_DAYS * DAY_MS });
      return redirect(back('organizer', null, hasFreeBusy ? { signedin: '1' } : { error: 'noscope' }), [clear, cookie('bookus_s', sess, { maxAge: SESSION_DAYS * 86400, secure: isSecure(req) })]);
    }

    let grp;
    try {
      grp = await invitedGroup(st.g, st.k);
    } catch {
      return redirect(back('organizer', null, { error: 'invite' }), [clear]);
    }
    if (!hasFreeBusy || !t.refreshToken) {
      if (t.refreshToken) await google.revoke(t.refreshToken);
      return redirect(back('guest', info, { error: 'noscope' }), [clear]);
    }
    try {
      const saved = await savePerson(grp, { name: cleanText(t.name, 80) || t.email.split('@')[0], email: t.email.toLowerCase(), kind: 'google', plain: t.refreshToken });
      return redirect(`${back('guest', info, { joined: '1' })}#pid=${saved.pid}&rk=${saved.removeKey}`, [clear]);
    } catch (err) {
      if (err instanceof InputError) return redirect(back('guest', info, { error: 'full' }), [clear]);
      throw err;
    }
  }

  return async (req) => {
    try {
      return await route(req);
    } catch (err) {
      if (err instanceof HttpError) return json(err.status, { error: err.message, ...(err.diag ? { code: err.diag } : {}) });
      if (err instanceof InputError) return json(400, { error: err.message });
      if (err instanceof FeedError) return json(400, { error: err.message, code: err.diag });
      if (err?.code === 'NOT_CONFIGURED') return json(503, { error: 'Book Us is still being set up.' });
      console.error('Book Us error', err);
      return json(500, { error: 'Something went wrong. Please try again.', code: err?.diag || 'unknown' });
    }
  };
}

