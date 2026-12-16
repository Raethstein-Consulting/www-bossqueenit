// Where the calendar sync reads from and writes to: Google Calendar API for calendars shared
// with Ocean's account, plain HTTPS for .ics feeds. Shapes everything for runSync (sync.mjs).
import { listEvents, insertEvent, updateEvent, deleteEvent, freeBusy } from './google.mjs';
import { eventsInRange } from './ics.mjs';

const GOOGLE_FIELDS =
  'id,iCalUID,status,eventType,summary,description,location,start,end,transparency,hangoutLink,' +
  'organizer(email,displayName,self),attendees(email,displayName,responseStatus,self,organizer,resource),' +
  'conferenceData(entryPoints(entryPointType,uri))';

/** Google Calendar API event -> normalized event for runSync. */
export function fromGoogle(e) {
  const allDay = !!e.start?.date;
  const links = new Set();
  if (e.hangoutLink) links.add(e.hangoutLink);
  for (const p of e.conferenceData?.entryPoints || []) if (p.entryPointType === 'video' && p.uri) links.add(p.uri);
  const self = (e.attendees || []).find((a) => a.self);
  return {
    key: e.id,
    uid: e.iCalUID || '',
    summary: e.summary || '',
    description: e.description || '',
    location: e.location || '',
    links: [...links],
    organizer: e.organizer ? { name: e.organizer.displayName || '', email: e.organizer.email || '' } : null,
    attendees: (e.attendees || []).filter((a) => !a.resource).map((a) => ({ name: a.displayName || '', email: a.email || '', status: a.responseStatus })),
    startMs: allDay ? Date.parse(`${e.start.date}T00:00:00Z`) : Date.parse(e.start.dateTime),
    endMs: allDay ? Date.parse(`${e.end.date}T00:00:00Z`) : Date.parse(e.end.dateTime),
    allDay,
    startDate: allDay ? e.start.date : null,
    endDate: allDay ? e.end.date : null,
    busy: e.transparency !== 'transparent',
    cancelled: e.status === 'cancelled' || ['workingLocation', 'birthday'].includes(e.eventType),
    declined: self?.responseStatus === 'declined',
  };
}

/**
 * Busy blocks for a calendar shared as "See only free/busy": no titles or details are available,
 * so each busy stretch becomes a "Busy (label)" copy.
 */
export function fromFreeBusy(calId, label, busy) {
  return busy.map((b) => ({
    key: `busy|${b.start}|${b.end}`,
    uid: '',
    summary: `Busy (${label})`,
    description: `Only free/busy is shared from ${calId}, so details aren't available.`,
    location: '',
    links: [],
    organizer: null,
    attendees: [],
    startMs: Date.parse(b.start),
    endMs: Date.parse(b.end),
    allDay: false,
    startDate: null,
    endDate: null,
    busy: true,
    cancelled: false,
    declined: false,
  }));
}

/** Events from a shared Google calendar; falls back to free/busy when details aren't shared. */
export async function listGoogleSource(cfg, calId, label, a, b, deps = { listEvents, freeBusy }) {
  try {
    return (await deps.listEvents(cfg, calId, a, b, GOOGLE_FIELDS)).map(fromGoogle);
  } catch (err) {
    if (err.status !== 403 && err.status !== 404) {
      err.diag = `google_${err.status || 'failed'}`;
      throw err;
    }
  }
  const cal = (await deps.freeBusy(cfg, [calId], a, b))[calId];
  if (!cal || cal.errors?.length) {
    const err = new Error('Calendar not shared with this account');
    err.diag = 'google_not_shared';
    throw err;
  }
  return fromFreeBusy(calId, label, cal.busy || []);
}

/** .ics occurrence -> normalized event for runSync. */
export function fromIcs(o) {
  const links = [];
  const meet = `${o.location} ${o.url}`.match(/https:\/\/[^\s<>"]*(zoom\.us|teams\.microsoft\.com|meet\.google\.com|webex\.com)[^\s<>"]*/i);
  if (meet) links.push(meet[0]);
  return {
    key: o.key,
    uid: o.uid,
    summary: o.summary,
    description: o.description,
    location: o.location,
    links,
    organizer: o.organizer,
    attendees: o.attendees,
    startMs: o.startMs,
    endMs: o.endMs,
    allDay: o.allDay,
    startDate: o.startDate,
    endDate: o.endDate,
    busy: o.busy,
    cancelled: false,
    declined: false,
  };
}

/** Downloads an .ics feed. Errors carry a short `diag` code, never the address (it works like a password). */
export async function fetchIcs(url) {
  let res;
  try {
    res = await fetch(url.replace(/^webcal:/i, 'https:'), { headers: { Accept: 'text/calendar' }, redirect: 'follow' });
  } catch {
    const err = new Error('Feed unreachable');
    err.diag = 'feed_unreachable';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(`Feed returned ${res.status}`);
    err.diag = `feed_${res.status}`;
    throw err;
  }
  const text = await res.text();
  if (!text.includes('BEGIN:VCALENDAR')) {
    const err = new Error('Not a calendar feed');
    err.diag = 'feed_not_ics';
    throw err;
  }
  return text;
}

/** The real calendars, shaped for runSync. */
export function syncApi(cfg) {
  const s = cfg.sync;
  const sources = [
    ...s.googleCalendars.map((calId) => ({
      label: calId,
      list: (a, b) => listGoogleSource(cfg, calId, s.googleLabels[calId] || calId, a, b),
    })),
    ...s.icsFeeds.map((f) => ({
      label: f.label,
      list: async (a, b) => eventsInRange(await fetchIcs(f.url), a, b, cfg.timeZone).map(fromIcs),
    })),
  ];
  return {
    sources,
    listTarget: (a, b) => listEvents(cfg, s.target, a, b, 'id,iCalUID,status,start,extendedProperties'),
    create: (body) => insertEvent(cfg, s.target, body),
    update: (id, body) => updateEvent(cfg, s.target, id, body),
    remove: (id) => deleteEvent(cfg, s.target, id).catch((err) => {
      if (err.status === 404 || err.status === 410) return null; // already gone
      throw err;
    }),
  };
}

/** Read-only check that each source can be read. Codes only. */
export async function syncHealth(cfg) {
  const out = { syncEnabled: cfg.sync.enabled };
  const api = syncApi(cfg);
  const now = Date.now();
  for (const [i, src] of api.sources.entries()) {
    try {
      await src.list(now, now + 86_400_000);
      out[`syncSource${i + 1}`] = 'ok';
    } catch (err) {
      out[`syncSource${i + 1}`] = err.diag || 'failed';
    }
  }
  return out;
}
