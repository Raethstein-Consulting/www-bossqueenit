// One-way calendar sync: copies events from other calendars (Google calendars shared with
// Ocean's account, and .ics feeds such as Outlook's "Publish a calendar" link) into her
// Boss Queen IT calendar. Each copy carries the full details with a note at the top of its
// description, and hidden private tags so it is updated or removed when the original changes.
// Runs on a schedule (see netlify/functions/calendar-sync.mjs).
import { createHash } from 'node:crypto';

export const SYNC_MARK = 'Synced by AI Wing Woman';
export const SYNC_TAG = 'aiwwSync';
const DAY = 86_400_000;

const sha = (s) => createHash('sha256').update(s).digest('hex');

/** The hidden tag value identifying the original event. Calendar tag values are limited to 1024 characters. */
export function copyKey(source, key) {
  return sha(`${source}|${key}`).slice(0, 40);
}

const isHtml = (s) => /<(br|p|div|a|b|i|span|ul|li|table|font|html)\b[^>]*>/i.test(s || '');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function person(p) {
  if (!p) return '';
  if (p.name && p.email && p.name !== p.email) return `${p.name} <${p.email}>`;
  return p.name || p.email || '';
}

const STATUS = { accepted: 'accepted', declined: 'declined', tentative: 'maybe', needsAction: 'no reply yet' };

/** Description for the copy: the sync note, who's invited, the join link, then the original notes. */
export function copyDescription(ev) {
  const head = [`${SYNC_MARK} from ${ev.source}. Edit the original there: changes made to this copy get overwritten.`];
  const org = person(ev.organizer);
  if (org) head.push(`Organizer: ${org}`);
  const guests = (ev.attendees || []).filter((a) => person(a) && (!ev.organizer || a.email !== ev.organizer.email));
  if (guests.length) head.push(`Guests: ${guests.map((a) => `${person(a)} (${STATUS[a.status] || 'no reply yet'})`).join(', ')}`);
  for (const link of ev.links || []) head.push(`Join: ${link}`);
  const body = ev.description || '';
  let out;
  if (isHtml(body)) out = `${head.map(esc).join('<br>')}<hr>${body}`;
  else out = `${head.join('\n')}${body ? `\n\n----------\n\n${body}` : ''}`;
  return out.length > 8000 ? `${out.slice(0, 7990)}…` : out;
}

/** Google Calendar event body for a copy, without its tags. */
export function copyBody(cfg, ev) {
  const tz = cfg.timeZone;
  return {
    summary: ev.summary || '(no title)',
    location: ev.location || '',
    description: copyDescription(ev),
    start: ev.allDay ? { date: ev.startDate } : { dateTime: new Date(ev.startMs).toISOString(), timeZone: tz },
    end: ev.allDay ? { date: ev.endDate } : { dateTime: new Date(ev.endMs).toISOString(), timeZone: tz },
    transparency: ev.busy ? 'opaque' : 'transparent',
    visibility: cfg.sync.visibility,
    // The original calendar already sends reminders; don't double them.
    reminders: { useDefault: false },
  };
}

export function tagged(body, source, key) {
  return {
    ...body,
    extendedProperties: {
      private: { [SYNC_TAG]: '1', aiwwKey: copyKey(source, key), aiwwHash: sha(JSON.stringify(body)).slice(0, 40), aiwwSource: source.slice(0, 200) },
    },
  };
}

/** True when an event should not be copied. */
export function skipReason(ev) {
  if (ev.cancelled) return 'cancelled';
  if (/^\s*cancell?ed:/i.test(ev.summary || '')) return 'cancelled';
  if (ev.declined) return 'declined';
  if ((ev.description || '').includes(SYNC_MARK)) return 'is_a_copy'; // never copy a copy (no loops)
  return null;
}

/**
 * api: {
 *   sources: [{ label, list(minMs, maxMs) -> normalized events }],
 *   listTarget(minMs, maxMs) -> Google events on the target calendar (with iCalUID, extendedProperties),
 *   create(body), update(id, body), remove(id)
 * }
 * Normalized event: { key, uid, summary, description, location, links, organizer, attendees,
 *   startMs, endMs, allDay, startDate, endDate, busy, cancelled, declined }
 * Returns counts only (no event details), safe to log.
 */
export async function runSync(cfg, api, now = Date.now()) {
  const s = cfg.sync;
  const minMs = now;
  const maxMs = now + s.daysAhead * DAY;
  const done = { sources: 0, sourceErrors: [], seen: 0, skipped: 0, created: 0, updated: 0, removed: 0, pending: 0, planned: { created: 0, updated: 0, removed: 0 }, dryRun: !s.enabled };

  const target = await api.listTarget(minMs, maxMs);
  const copies = new Map(); // aiwwKey -> event
  const ownUids = new Set(); // events already on the calendar that aren't copies
  for (const e of target) {
    if (e.status === 'cancelled') continue;
    const p = e.extendedProperties?.private || {};
    if (p[SYNC_TAG] === '1') {
      if (copies.has(p.aiwwKey)) { if (s.enabled) await api.remove(e.id); } // a duplicate copy: keep one
      else copies.set(p.aiwwKey, e);
    } else if (e.iCalUID) ownUids.add(e.iCalUID);
  }

  const wanted = new Map(); // aiwwKey -> { body, startMs }
  const okSources = new Set();
  const taken = new Set(); // uid|start: the same meeting on two source calendars is copied once
  for (const src of api.sources) {
    let events;
    try {
      events = await src.list(minMs, maxMs);
    } catch (err) {
      done.sourceErrors.push(`${api.sources.indexOf(src) + 1}:${err.diag || 'failed'}`);
      continue; // leave this source's copies alone until it can be read again
    }
    okSources.add(src.label);
    done.sources++;
    for (const ev of events) {
      done.seen++;
      const dupe = `${ev.uid}|${ev.startMs}`;
      if (skipReason(ev) || (ev.uid && ownUids.has(ev.uid)) || (ev.uid && taken.has(dupe))) { done.skipped++; continue; }
      if (ev.uid) taken.add(dupe);
      const body = tagged(copyBody(cfg, { ...ev, source: src.label }), src.label, ev.key);
      wanted.set(body.extendedProperties.private.aiwwKey, { body, startMs: ev.startMs });
    }
  }

  const ops = [];
  for (const [key, w] of wanted) {
    const have = copies.get(key);
    if (!have) ops.push({ at: w.startMs, run: () => api.create(w.body), kind: 'created' });
    else if (have.extendedProperties.private.aiwwHash !== w.body.extendedProperties.private.aiwwHash) {
      ops.push({ at: w.startMs, run: () => api.update(have.id, w.body), kind: 'updated' });
    }
  }
  for (const [key, e] of copies) {
    if (wanted.has(key)) continue;
    if (!okSources.has(e.extendedProperties.private.aiwwSource)) continue; // source unreadable or no longer listed
    const at = Date.parse(e.start?.dateTime || e.start?.date || '') || now;
    ops.push({ at, run: () => api.remove(e.id), kind: 'removed' });
  }

  ops.sort((a, b) => a.at - b.at); // soonest first; the rest happen on the next run
  for (const op of ops) done.planned[op.kind]++;
  for (const [i, op] of ops.entries()) {
    if (!s.enabled || i >= s.maxWritesPerRun) { done.pending++; continue; }
    await op.run();
    done[op.kind]++;
  }
  return done;
}
