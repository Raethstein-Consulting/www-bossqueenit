// Cleans up after cancelled bookings. A booking counts as cancelled when Ocean deletes the
// meeting, Ocean declines it, or the client declines it. Its 🚗 travel blocks are then removed,
// and any block the booking replaced (the previous stop's drive home, or the old drive to the
// next stop) is put back. Runs on a schedule (see netlify/functions/booking-cleanup.mjs).
import { TAG, TRAVEL_MARK, listTagged, getEvent, deleteEvent, updateEvent, createEvent } from './google.mjs';

const DAY = 86_400_000;

/** Private tags. Calendar keeps them hidden from guests. Values are strings of at most 1024 characters. */
export function meetingTag() {
  return { private: { [TAG]: '1', bookmeKind: 'meeting' } };
}

export function travelTag(ownerId, { restoreHome, restorePrev } = {}) {
  const p = { [TAG]: '1', bookmeKind: 'travel', bookmeFor: ownerId || '' };
  if (restoreHome !== undefined) p.bookmeRestoreHome = restoreHome ? snapshot(restoreHome) : '';
  if (restorePrev !== undefined) p.bookmeRestorePrev = restorePrev ? snapshot(restorePrev) : '';
  return { private: p };
}

/** A travel block's state, small enough for one tag value. */
export function snapshot(b) {
  const s = { s: b.title.slice(0, 150), a: b.start, b: b.end, d: (b.description || '').replace(TRAVEL_MARK, '').trim().slice(0, 500), o: b.owner || '' };
  return JSON.stringify(s);
}

function parse(v) {
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

/** True when Ocean or every guest has declined. */
export function isDeclined(ev) {
  const att = ev?.attendees || [];
  if (att.some((a) => a.self && a.responseStatus === 'declined')) return true;
  const guests = att.filter((a) => !a.self && !a.organizer);
  return guests.length > 0 && guests.every((a) => a.responseStatus === 'declined');
}

/**
 * api: { listTagged(minMs, maxMs), getEvent(id), deleteEvent(id), updateEvent(id, patch), createEvent(body) }
 * Returns a summary of what it did (counts only, no client data).
 */
export async function runCleanup(cfg, api, now = Date.now()) {
  const tz = cfg.timeZone;
  const items = await api.listTagged(now, now + (cfg.horizonDays + 2) * DAY);
  const meetings = new Map();
  const blocks = [];
  for (const e of items) {
    if (e.status === 'cancelled') continue;
    const kind = e.extendedProperties?.private?.bookmeKind;
    if (kind === 'meeting') meetings.set(e.id, e);
    else if (kind === 'travel') blocks.push(e);
  }

  // Which bookings are cancelled, and how.
  const dead = new Map(); // meeting id -> 'declined' | 'deleted'
  for (const m of meetings.values()) if (isDeclined(m)) dead.set(m.id, 'declined');
  const owners = new Set(blocks.map((b) => b.extendedProperties.private.bookmeFor).filter(Boolean));
  for (const id of owners) {
    if (meetings.has(id)) continue; // still listed and not declined (or already marked)
    const m = await api.getEvent(id);
    if (!m || m.status === 'cancelled') dead.set(id, 'deleted');
    else if (isDeclined(m)) dead.set(id, 'declined');
  }

  const iso = (ms) => ({ dateTime: new Date(ms).toISOString(), timeZone: tz });
  const body = (snap, ownerId) => ({
    summary: snap.s,
    start: iso(snap.a),
    end: iso(snap.b),
    description: `${snap.d ? `${snap.d}\n` : ''}${TRAVEL_MARK}`,
    transparency: 'opaque',
    extendedProperties: travelTag(ownerId, { restorePrev: null }),
  });
  const alive = (ownerId) => ownerId && !dead.has(ownerId);

  const done = { meetingsRemoved: 0, blocksRemoved: 0, blocksRestored: 0 };
  for (const [id, how] of dead) {
    if (how === 'declined') {
      await api.deleteEvent(id);
      done.meetingsRemoved++;
    }
    for (const b of blocks.filter((x) => x.extendedProperties.private.bookmeFor === id)) {
      const p = b.extendedProperties.private;
      const prev = parse(p.bookmeRestorePrev);
      if (prev && alive(prev.o)) {
        await api.updateEvent(b.id, body(prev, prev.o)); // back to the drive it replaced
        done.blocksRestored++;
      } else {
        await api.deleteEvent(b.id);
        done.blocksRemoved++;
      }
      const home = parse(p.bookmeRestoreHome);
      if (home && alive(home.o) && home.a > now) {
        await api.createEvent(body(home, home.o)); // the previous stop's drive home again
        done.blocksRestored++;
      }
    }
  }
  return done;
}

/** The real Google Calendar, shaped for runCleanup. */
export function calendarApi(cfg) {
  const cal = cfg.calendarIds[0];
  return {
    listTagged: (a, b) => listTagged(cfg, a, b),
    getEvent: (id) => getEvent(cfg, id),
    deleteEvent: (id) => deleteEvent(cfg, cal, id).catch((err) => {
      if (err.status === 404 || err.status === 410) return null; // already gone
      throw err;
    }),
    updateEvent: (id, patch) => updateEvent(cfg, cal, id, patch),
    createEvent: (body) => createEvent(cfg, body, { sendUpdates: 'none' }),
  };
}
