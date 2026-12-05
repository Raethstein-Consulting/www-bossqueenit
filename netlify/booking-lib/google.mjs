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
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

/**
 * Busy, timed events between two instants across all configured calendars.
 * Skips: free ("transparent") events, cancelled events, events Ocean declined, all-day events,
 * and titles matching ignore prefixes. Duplicates (same event synced to two calendars) are merged.
 */
export async function listBusyEvents(cfg, timeMinMs, timeMaxMs) {
  const seen = new Map();
  for (const calId of cfg.calendarIds) {
    let pageToken;
    do {
      const q = new URLSearchParams({
        timeMin: new Date(timeMinMs).toISOString(),
        timeMax: new Date(timeMaxMs).toISOString(),
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        fields: 'nextPageToken,items(id,iCalUID,status,summary,location,start,end,transparency,attendees(self,responseStatus))',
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
        if (cfg.ignoreTitlePrefixes.some((pfx) => title.startsWith(pfx))) continue;
        const start = Date.parse(e.start.dateTime);
        const end = Date.parse(e.end.dateTime);
        const key = `${e.iCalUID || e.id}|${start}`;
        const prev = seen.get(key);
        // Keep the copy that has a location, if only one does.
        if (!prev || (!prev.location && e.location)) seen.set(key, { start, end, location: e.location || null, title });
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return [...seen.values()];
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
