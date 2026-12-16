// Thin wrappers around Google Calendar API and Google Maps Routes API (plain fetch, no SDK).

let tokenCache = { token: null, exp: 0 };

async function accessToken(g) {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60_000) return tokenCache.token;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: g.clientId,
      client_secret: g.clientSecret,
      refresh_token: g.refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    const body = await res.text();
    const err = new Error(`Google token refresh failed: ${res.status} ${body}`);
    err.diag = `token_${(body.match(/"error"\s*:\s*"([a-z_]+)"/) || [])[1] || res.status}`;
    throw err;
  }
  const j = await res.json();
  tokenCache = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.token;
}

async function gcal(g, path, init = {}) {
  const token = await accessToken(g);
  const res = await fetch(`https://www.googleapis.com/calendar/v3${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) {
    const err = new Error(`Calendar API ${path} failed: ${res.status} ${await res.text()}`);
    err.diag = `calendar_${res.status}`;
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export const TRAVEL_PREFIX = '🚗';
export const TRAVEL_MARK = 'Added by the booking page.';
/** Private tag on everything the page creates, so the cleanup job can find it again. */
export const TAG = 'bookme';

/** "1200 SW 6th St" -> "1200 SW 6th St, Gainesville, FL" when an address has no city. */
export function withDefaultCity(cfg, loc) {
  if (!loc || !cfg.defaultCity || loc.includes(',') || /^https?:/i.test(loc.trim())) return loc;
  return `${loc.trim()}, ${cfg.defaultCity}`;
}

/**
 * Busy, timed events between two instants across all configured calendars.
 * Skips: free ("transparent") events, cancelled events, events Ocean declined, all-day events,
 * and titles matching ignore prefixes. Duplicates (same event synced to two calendars) are merged.
 */
export async function listBusyEvents(cfg, timeMinMs, timeMaxMs) {
  const seen = new Map();
  const travelBlocks = [];
  for (const calId of cfg.calendarIds) {
    let pageToken;
    do {
      const q = new URLSearchParams({
        timeMin: new Date(timeMinMs).toISOString(),
        timeMax: new Date(timeMaxMs).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        fields: 'nextPageToken,items(id,iCalUID,status,summary,description,location,start,end,transparency,attendees(self,responseStatus),extendedProperties)',
      });
      if (pageToken) q.set('pageToken', pageToken);
      let data;
      try {
        data = await gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?${q}`);
      } catch (err) {
        if (err.diag) err.diag += `_cal${cfg.calendarIds.indexOf(calId) + 1}`; // which calendar, without naming it
        throw err;
      }
      for (const e of data.items || []) {
        if (e.status === 'cancelled' || e.transparency === 'transparent') continue;
        if (!e.start?.dateTime || !e.end?.dateTime) continue; // all-day
        if (e.attendees?.some((a) => a.self && a.responseStatus === 'declined')) continue;
        const title = e.summary || '';
        const start = Date.parse(e.start.dateTime);
        const end = Date.parse(e.end.dateTime);
        // 🚗 travel blocks are recalculated from real addresses, so they never count as busy.
        // Ones the booking page made are kept aside so a new booking can move or remove them.
        if (title.startsWith(TRAVEL_PREFIX)) {
          if ((e.description || '').includes(TRAVEL_MARK)) {
            const own = e.extendedProperties?.private || {};
            travelBlocks.push({ id: e.id, calId, title, start, end, description: e.description, owner: own.bookmeFor || null });
          }
          continue;
        }
        if (cfg.ignoreTitlePrefixes.some((pfx) => title.startsWith(pfx))) continue;
        const key = `${e.iCalUID || e.id}|${start}`;
        const prev = seen.get(key);
        // Keep the copy that has a location, if only one does.
        const location = withDefaultCity(cfg, e.location || null);
        const desc = e.description || '';
        const movable = !!cfg.movableMark && desc.includes(cfg.movableMark);
        const required = movable && !!cfg.requiredPattern && new RegExp(cfg.requiredPattern, 'i').test(`${title}\n${desc}`);
        if (!prev || (!prev.location && location)) seen.set(key, { start, end, location, title, id: e.id, calId, movable, required, description: desc });
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return { events: [...seen.values()], travelBlocks };
}

export async function updateEvent(cfg, calId, id, patch) {
  return gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}?sendUpdates=none`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteEvent(cfg, calId, id) {
  return gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}?sendUpdates=none`, { method: 'DELETE' });
}

/** Everything the booking page made (meetings and 🚗 blocks) between two instants, on the main calendar. */
export async function listTagged(cfg, timeMinMs, timeMaxMs) {
  const calId = cfg.calendarIds[0];
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({
      timeMin: new Date(timeMinMs).toISOString(),
      timeMax: new Date(timeMaxMs).toISOString(),
      singleEvents: 'true',
      maxResults: '250',
      privateExtendedProperty: `${TAG}=1`,
      fields: 'nextPageToken,items(id,status,summary,description,start,end,attendees(self,organizer,responseStatus),extendedProperties)',
    });
    if (pageToken) q.set('pageToken', pageToken);
    const data = await gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?${q}`);
    out.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

/** One event by id on the main calendar, or null if it is gone. Deleted events come back as status "cancelled". */
export async function getEvent(cfg, id) {
  const calId = cfg.calendarIds[0];
  try {
    return await gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events/${encodeURIComponent(id)}?fields=id,status,attendees(self,organizer,responseStatus)`);
  } catch (err) {
    if (err.status === 404 || err.status === 410) return null;
    throw err;
  }
}

export async function createEvent(cfg, body, { sendUpdates = 'all', meet = false } = {}) {
  const calId = cfg.calendarIds[0];
  const q = new URLSearchParams({ sendUpdates });
  if (meet) q.set('conferenceDataVersion', '1');
  return gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?${q}`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/**
 * Driving minutes from `from` to `to`, leaving at `departMs`, using live/predicted traffic
 * when the departure is in the future. Billed as Routes API "Compute Routes Pro".
 */
export async function driveMinutes(cfg, from, to, departMs) {
  const body = {
    origin: { address: from },
    destination: { address: to },
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
    regionCode: 'us',
  };
  if (departMs > Date.now() + 60_000) body.departureTime = new Date(departMs).toISOString();
  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': cfg.google.mapsKey,
      'X-Goog-FieldMask': 'routes.duration',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error(`Routes API failed: ${res.status} ${await res.text()}`);
    err.diag = `routes_${res.status}`;
    throw err;
  }
  const j = await res.json();
  const dur = j.routes?.[0]?.duration; // e.g. "1234s"
  if (!dur) {
    const err = new Error(`No driving route found to "${to}"`);
    err.code = 'NO_ROUTE';
    throw err;
  }
  return Math.ceil(parseInt(dur, 10) / 60);
}

// ---------- Google Contacts (People API) ----------

async function people(g, path, init = {}) {
  const token = await accessToken(g);
  const res = await fetch(`https://people.googleapis.com/v1/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers || {}) },
  });
  if (!res.ok) {
    const err = new Error(`People API ${path} failed: ${res.status} ${await res.text()}`);
    err.diag = `contacts_${res.status}`;
    throw err;
  }
  return res.json();
}

/**
 * Adds the client to Ocean's Google Contacts, or, if a contact with that email exists,
 * adds this meeting to the top of its notes. Requires the contacts scope on the refresh token.
 */
export async function saveContact(cfg, { name, email, phone, address, note }) {
  const g = cfg.google;
  const readMask = 'names,emailAddresses,biographies';
  // Google asks for an empty "warm-up" search before searchContacts returns fresh results.
  await people(g, `people:searchContacts?query=&readMask=${readMask}`);
  const found = await people(g, `people:searchContacts?query=${encodeURIComponent(email)}&readMask=${readMask}&pageSize=10`);
  const match = (found.results || [])
    .map((r) => r.person)
    .find((p) => (p.emailAddresses || []).some((e) => (e.value || '').toLowerCase() === email.toLowerCase()));

  if (match) {
    const old = match.biographies?.[0]?.value || '';
    await people(g, `${match.resourceName}:updateContact?updatePersonFields=biographies`, {
      method: 'PATCH',
      body: JSON.stringify({
        etag: match.etag,
        biographies: [{ value: old ? `${note}\n\n${old}` : note, contentType: 'TEXT_PLAIN' }],
      }),
    });
    return { action: 'updated' };
  }
  await people(g, 'people:createContact', {
    method: 'POST',
    body: JSON.stringify({
      names: [{ unstructuredName: name }],
      emailAddresses: [{ value: email }],
      ...(phone ? { phoneNumbers: [{ value: phone }] } : {}),
      ...(address ? { addresses: [{ formattedValue: address }] } : {}),
      biographies: [{ value: note, contentType: 'TEXT_PLAIN' }],
    }),
  });
  return { action: 'created' };
}

/** Read-only checks for troubleshooting. Returns only booleans and short codes, never data. */
export async function healthCheck(cfg) {
  const out = {};
  try {
    const token = await accessToken(cfg.google);
    out.googleSignIn = 'ok';
    const info = await (await fetch(`https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(token)}`)).json();
    const scopes = String(info.scope || '').split(' ');
    out.calendarPermission = scopes.some((x) => x.endsWith('/calendar.events'));
    out.contactsPermission = scopes.some((x) => x.endsWith('/contacts'));
  } catch (err) {
    out.googleSignIn = err.diag || 'failed';
    return out;
  }
  for (const [i, calId] of cfg.calendarIds.entries()) {
    try {
      await gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?maxResults=1&fields=kind`);
      out[`calendar${i + 1}`] = 'ok';
    } catch (err) {
      out[`calendar${i + 1}`] = err.diag || 'failed';
    }
  }
  try {
    await people(cfg.google, 'people:searchContacts?query=&readMask=names');
    out.contactsApi = 'ok';
  } catch (err) {
    out.contactsApi = err.diag || 'failed';
  }
  return out;
}

// ---------- Calendar sync helpers ----------

/** Every event between two instants on one calendar (recurring events expanded). */
export async function listEvents(cfg, calId, timeMinMs, timeMaxMs, fields, extra = {}) {
  const out = [];
  let pageToken;
  do {
    const q = new URLSearchParams({
      timeMin: new Date(timeMinMs).toISOString(),
      timeMax: new Date(timeMaxMs).toISOString(),
      singleEvents: 'true',
      maxResults: '250',
      fields: `nextPageToken,items(${fields})`,
      ...extra,
    });
    if (pageToken) q.set('pageToken', pageToken);
    const data = await gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?${q}`);
    out.push(...(data.items || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

/** Adds an event to a calendar without emailing anyone. */
export async function insertEvent(cfg, calId, body) {
  return gcal(cfg.google, `/calendars/${encodeURIComponent(calId)}/events?sendUpdates=none`, {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

/** Busy times on calendars Ocean can see only as free/busy. Returns { [calId]: { busy: [{start,end}], errors? } }. */
export async function freeBusy(cfg, calIds, timeMinMs, timeMaxMs) {
  const data = await gcal(cfg.google, '/freeBusy', {
    method: 'POST',
    body: JSON.stringify({
      timeMin: new Date(timeMinMs).toISOString(),
      timeMax: new Date(timeMaxMs).toISOString(),
      items: calIds.map((id) => ({ id })),
    }),
  });
  return data.calendars || {};
}
