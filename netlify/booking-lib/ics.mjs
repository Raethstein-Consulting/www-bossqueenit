// Minimal iCalendar (.ics) reader with recurring-event expansion. No dependencies.
// Handles what Google "secret address" and Outlook "Publish a calendar" feeds contain:
// folded lines, TZID time zones (IANA or Windows names), all-day events, DURATION,
// RRULE (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY,
// BYMONTH, BYSETPOS), EXDATE, and moved or cancelled single occurrences (RECURRENCE-ID).

const DAY = 86_400_000;

// ---------- time zones ----------

const WINDOWS_TZ = {
  'eastern standard time': 'America/New_York',
  'us eastern standard time': 'America/Indiana/Indianapolis',
  'central standard time': 'America/Chicago',
  'mountain standard time': 'America/Denver',
  'us mountain standard time': 'America/Phoenix',
  'pacific standard time': 'America/Los_Angeles',
  'alaskan standard time': 'America/Anchorage',
  'hawaiian standard time': 'Pacific/Honolulu',
  'atlantic standard time': 'America/Halifax',
  'sa pacific standard time': 'America/Bogota',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  'w. europe standard time': 'Europe/Berlin',
  'romance standard time': 'Europe/Paris',
  'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw',
  'india standard time': 'Asia/Kolkata',
  'utc': 'UTC',
  'coordinated universal time': 'UTC',
};

const validTz = new Map();
function isIana(tz) {
  if (!validTz.has(tz)) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); validTz.set(tz, true); } catch { validTz.set(tz, false); }
  }
  return validTz.get(tz);
}

/** TZID as written in a feed -> IANA zone, or the fallback when unknown. */
export function resolveTz(tzid, fallback) {
  if (!tzid) return fallback;
  const t = tzid.replace(/^"|"$/g, '').trim();
  if (isIana(t)) return t;
  const lower = t.toLowerCase();
  if (WINDOWS_TZ[lower]) return WINDOWS_TZ[lower];
  // e.g. "(UTC-05:00) Eastern Time (US & Canada)"
  if (/eastern time/.test(lower)) return 'America/New_York';
  if (/central time/.test(lower)) return 'America/Chicago';
  if (/mountain time/.test(lower)) return /arizona/.test(lower) ? 'America/Phoenix' : 'America/Denver';
  if (/pacific time/.test(lower)) return 'America/Los_Angeles';
  // Some feeds put an IANA name inside a longer id, e.g. "/citadel.org/.../America/New_York".
  const m = t.match(/[A-Za-z]+\/[A-Za-z_]+(?:\/[A-Za-z_]+)?$/);
  if (m && isIana(m[0])) return m[0];
  return fallback;
}

const fmtCache = new Map();
function offsetMs(ms, tz) {
  if (!fmtCache.has(tz)) {
    fmtCache.set(tz, new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    }));
  }
  const p = Object.fromEntries(fmtCache.get(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock time (expressed as if it were UTC) in `tz` -> real instant. */
export function wallToInstant(wallMs, tz) {
  if (tz === 'UTC') return wallMs;
  let ts = wallMs - offsetMs(wallMs, tz);
  const off2 = offsetMs(ts, tz);
  if (wallMs - off2 !== ts) ts = wallMs - off2;
  return ts;
}

// ---------- parsing ----------

function unescapeText(v) {
  return v.replace(/\\([nN\\,;])/g, (_, c) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** One content line -> { name, params, value }. */
function parseLine(line) {
  let i = 0;
  let inQuote = false;
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) break;
  }
  const head = line.slice(0, i);
  const value = line.slice(i + 1);
  const parts = [];
  let cur = '';
  inQuote = false;
  for (const c of head) {
    if (c === '"') inQuote = !inQuote;
    if (c === ';' && !inQuote) { parts.push(cur); cur = ''; } else cur += c;
  }
  parts.push(cur);
  const params = {};
  for (const p of parts.slice(1)) {
    const eq = p.indexOf('=');
    if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return { name: parts[0].toUpperCase(), params, value };
}

/** .ics text -> list of raw VEVENT property lists. */
export function parseIcs(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const events = [];
  let cur = null;
  let depth = 0; // nested components inside a VEVENT (VALARM)
  for (const raw of lines) {
    if (!raw) continue;
    const line = parseLine(raw);
    if (line.name === 'BEGIN') {
      if (line.value.toUpperCase() === 'VEVENT' && !cur) { cur = []; depth = 0; }
      else if (cur) depth++;
      continue;
    }
    if (line.name === 'END') {
      if (cur && depth > 0) depth--;
      else if (cur && line.value.toUpperCase() === 'VEVENT') { events.push(cur); cur = null; }
      continue;
    }
    if (cur && depth === 0) cur.push(line);
  }
  return events;
}

/** A DTSTART/DTEND/EXDATE/RECURRENCE-ID value -> { allDay, date?, wall?, tz?, ms } (ms = instant, or UTC midnight for dates). */
export function parseDate(value, params, defaultTz) {
  const v = value.trim();
  const d = v.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (d || params.VALUE === 'DATE') {
    const [, y, m, dd] = d || v.match(/^(\d{4})(\d{2})(\d{2})/);
    const ms = Date.UTC(+y, +m - 1, +dd);
    return { allDay: true, date: `${y}-${m}-${dd}`, wall: ms, ms };
  }
  const t = v.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z?)$/);
  if (!t) return null;
  const [, y, m, dd, h, mi, s = '00', z] = t;
  const wall = Date.UTC(+y, +m - 1, +dd, +h, +mi, +s);
  if (z) return { allDay: false, wall, tz: 'UTC', ms: wall };
  const tz = resolveTz(params.TZID, defaultTz);
  return { allDay: false, wall, tz, ms: wallToInstant(wall, tz) };
}

function parseDuration(v) {
  const m = String(v).trim().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return 0;
  const [, sign, w = 0, d = 0, h = 0, mi = 0, s = 0] = m;
  const ms = ((+w * 7 + +d) * 24 * 3600 + +h * 3600 + +mi * 60 + +s) * 1000;
  return sign === '-' ? -ms : ms;
}

function mailto(v) {
  return String(v || '').replace(/^mailto:/i, '').trim();
}

const PARTSTAT = { ACCEPTED: 'accepted', DECLINED: 'declined', TENTATIVE: 'tentative', 'NEEDS-ACTION': 'needsAction' };

/** Raw property list -> plain event object (times not yet expanded). */
function toEvent(props, defaultTz) {
  const get = (n) => props.find((p) => p.name === n);
  const all = (n) => props.filter((p) => p.name === n);
  const start = get('DTSTART') && parseDate(get('DTSTART').value, get('DTSTART').params, defaultTz);
  if (!start) return null;
  let durationMs;
  const dtend = get('DTEND') && parseDate(get('DTEND').value, get('DTEND').params, defaultTz);
  if (dtend) durationMs = start.allDay ? dtend.wall - start.wall : dtend.ms - start.ms;
  else if (get('DURATION')) durationMs = parseDuration(get('DURATION').value);
  else durationMs = start.allDay ? DAY : 0;
  const exdates = [];
  for (const p of all('EXDATE')) for (const part of p.value.split(',')) {
    const x = parseDate(part, p.params, start.tz || defaultTz);
    if (x) exdates.push(x.ms);
  }
  const rid = get('RECURRENCE-ID') && parseDate(get('RECURRENCE-ID').value, get('RECURRENCE-ID').params, start.tz || defaultTz);
  const org = get('ORGANIZER');
  const busyStatus = (get('X-MICROSOFT-CDO-BUSYSTATUS')?.value || '').toUpperCase();
  const transp = (get('TRANSP')?.value || '').toUpperCase();
  return {
    uid: get('UID')?.value || '',
    summary: unescapeText(get('SUMMARY')?.value || ''),
    description: unescapeText(get('DESCRIPTION')?.value || ''),
    location: unescapeText(get('LOCATION')?.value || ''),
    url: get('URL')?.value || '',
    status: (get('STATUS')?.value || '').toUpperCase(),
    busy: !(transp === 'TRANSPARENT' || busyStatus === 'FREE'),
    organizer: org ? { name: org.params.CN || '', email: mailto(org.value) } : null,
    attendees: all('ATTENDEE').map((a) => ({
      name: a.params.CN || '',
      email: mailto(a.value),
      status: PARTSTAT[(a.params.PARTSTAT || '').toUpperCase()] || 'needsAction',
    })),
    start,
    durationMs,
    rrule: get('RRULE')?.value || '',
    exdates,
    recurrenceId: rid ? rid.ms : null,
  };
}

// ---------- recurrence ----------

const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

export function parseRrule(s) {
  const r = {};
  for (const part of String(s).split(';')) {
    const [k, v] = part.split('=');
    if (k && v !== undefined) r[k.toUpperCase()] = v;
  }
  return {
    freq: r.FREQ,
    interval: Math.max(1, parseInt(r.INTERVAL || '1', 10)),
    count: r.COUNT ? parseInt(r.COUNT, 10) : null,
    until: r.UNTIL || null,
    byday: r.BYDAY ? r.BYDAY.split(',').map((x) => {
      const m = x.match(/^([+-]?\d+)?([A-Z]{2})$/);
      return m ? { n: m[1] ? parseInt(m[1], 10) : 0, wd: WD[m[2]] } : null;
    }).filter(Boolean) : null,
    bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null,
    bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number) : null,
    bysetpos: r.BYSETPOS ? r.BYSETPOS.split(',').map(Number) : null,
    wkst: WD[r.WKST] ?? 1,
  };
}

const daysInMonth = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); // m is 0-based

/** Dates (UTC-midnight ms) in month (y, m) that match the rule's day filters. */
function daysInMonthMatching(y, m, rule, defaultDay) {
  const n = daysInMonth(y, m);
  let days = [];
  if (rule.bymonthday) {
    for (const d of rule.bymonthday) {
      const dd = d > 0 ? d : n + d + 1;
      if (dd >= 1 && dd <= n) days.push(dd);
    }
  } else if (rule.byday) {
    for (const { n: ord, wd } of rule.byday) {
      const matches = [];
      for (let d = 1; d <= n; d++) if (new Date(Date.UTC(y, m, d)).getUTCDay() === wd) matches.push(d);
      if (ord === 0) days.push(...matches);
      else {
        const pick = ord > 0 ? matches[ord - 1] : matches[matches.length + ord];
        if (pick) days.push(pick);
      }
    }
  } else if (defaultDay <= n) days.push(defaultDay);
  days = [...new Set(days)].sort((a, b) => a - b);
  if (rule.bysetpos) {
    days = rule.bysetpos.map((p) => (p > 0 ? days[p - 1] : days[days.length + p])).filter(Boolean);
    days.sort((a, b) => a - b);
  }
  return days.map((d) => Date.UTC(y, m, d));
}

/**
 * Wall-clock start times (as UTC-style ms) of every occurrence from DTSTART up to `untilWall`.
 * Stops after `limit` candidates so a bad rule can't run forever.
 */
export function expandWall(startWall, rule, untilWall, untilRuleMs, limit = 5000) {
  const out = [];
  const timeOfDay = startWall % DAY;
  const s = new Date(startWall);
  const sy = s.getUTCFullYear(), sm = s.getUTCMonth(), sd = s.getUTCDate();
  const startDay = startWall - timeOfDay;
  let emitted = 0;
  const push = (dayMs) => {
    const w = dayMs + timeOfDay;
    if (w < startWall) return true;
    if (untilRuleMs !== null && w > untilRuleMs) return false;
    if (rule.count !== null && emitted >= rule.count) return false;
    if (w > untilWall) return false;
    emitted++;
    out.push(w);
    return true;
  };
  const okMonth = (ms) => !rule.bymonth || rule.bymonth.includes(new Date(ms).getUTCMonth() + 1);
  const okWeekday = (ms) => !rule.byday || rule.byday.some((b) => b.wd === new Date(ms).getUTCDay());
  const okMonthDay = (ms) => {
    if (!rule.bymonthday) return true;
    const d = new Date(ms);
    const n = daysInMonth(d.getUTCFullYear(), d.getUTCMonth());
    return rule.bymonthday.some((x) => (x > 0 ? x : n + x + 1) === d.getUTCDate());
  };

  for (let step = 0; step < limit; step++) {
    let candidates = [];
    if (rule.freq === 'DAILY') {
      const day = startDay + step * rule.interval * DAY;
      if (okMonth(day) && okWeekday(day) && okMonthDay(day)) candidates = [day];
      else if (day > untilWall) break;
    } else if (rule.freq === 'WEEKLY') {
      const offset = (new Date(startDay).getUTCDay() - rule.wkst + 7) % 7;
      const weekStart = startDay - offset * DAY + step * rule.interval * 7 * DAY;
      if (weekStart > untilWall) break;
      const wds = rule.byday ? rule.byday.map((b) => b.wd) : [new Date(startDay).getUTCDay()];
      for (let i = 0; i < 7; i++) {
        const day = weekStart + i * DAY;
        if (wds.includes(new Date(day).getUTCDay()) && okMonth(day)) candidates.push(day);
      }
    } else if (rule.freq === 'MONTHLY') {
      const total = sm + step * rule.interval;
      const y = sy + Math.floor(total / 12), m = total % 12;
      if (Date.UTC(y, m, 1) > untilWall) break;
      if (!rule.bymonth || rule.bymonth.includes(m + 1)) candidates = daysInMonthMatching(y, m, rule, sd);
    } else if (rule.freq === 'YEARLY') {
      const y = sy + step * rule.interval;
      if (Date.UTC(y, 0, 1) > untilWall) break;
      const months = rule.bymonth ? rule.bymonth.map((x) => x - 1) : [sm];
      for (const m of months) {
        const r = rule.byday || rule.bymonthday ? rule : { ...rule, bymonthday: [sd] };
        candidates.push(...daysInMonthMatching(y, m, r, sd));
      }
    } else {
      return [startWall]; // unsupported rule: keep the first occurrence only
    }
    for (const day of candidates) if (!push(day)) return out;
  }
  return out;
}

/** "20261231T045959Z" or "20261231" -> wall-clock ms comparable with expandWall values. */
function untilToWall(until, tz, allDay) {
  if (!until) return null;
  const p = parseDate(until, {}, tz);
  if (!p) return null;
  if (allDay || p.allDay) return p.wall + (p.allDay ? DAY - 1 : 0);
  // UNTIL in UTC: convert the instant to the event's wall clock.
  return p.ms + offsetMs(p.ms, tz);
}

/**
 * All occurrences that overlap [minMs, maxMs).
 * Returns { key, uid, recurrenceKey, startMs, endMs, allDay, startDate, endDate, ...fields }.
 */
export function eventsInRange(text, minMs, maxMs, defaultTz = 'America/New_York') {
  const parsed = parseIcs(text).map((p) => toEvent(p, defaultTz)).filter(Boolean);
  const masters = new Map();
  const overrides = new Map(); // uid -> Map(original start ms -> event)
  for (const e of parsed) {
    if (e.recurrenceId !== null) {
      if (!overrides.has(e.uid)) overrides.set(e.uid, new Map());
      overrides.get(e.uid).set(e.recurrenceId, e);
    } else masters.set(e.uid || `${masters.size}`, e);
  }

  const out = [];
  const emit = (e, original, startMs, startWall) => {
    const allDay = e.start.allDay;
    const endMs = allDay ? startMs + e.durationMs : startMs + e.durationMs;
    // All-day events are dates, not instants: compare them using the default zone's midnight.
    const realStart = allDay ? wallToInstant(startWall, defaultTz) : startMs;
    const realEnd = allDay ? wallToInstant(startWall + e.durationMs, defaultTz) : endMs;
    if (realEnd <= minMs || realStart >= maxMs) return;
    if (e.status === 'CANCELLED') return;
    const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
    out.push({
      ...e,
      key: original === null ? e.uid : `${e.uid}|${new Date(original).toISOString()}`,
      startMs: realStart,
      endMs: realEnd,
      allDay,
      startDate: allDay ? iso(startWall) : null,
      endDate: allDay ? iso(startWall + Math.max(e.durationMs, DAY)) : null,
    });
  };

  for (const [uid, e] of masters) {
    const ovr = overrides.get(uid) || new Map();
    if (!e.rrule) { emit(e, null, e.start.ms, e.start.wall); continue; }
    const rule = parseRrule(e.rrule);
    const tz = e.start.tz || defaultTz;
    // Expand on the wall clock, a little past the window so moved occurrences are still found.
    const untilWall = maxMs + 2 * DAY + (e.start.allDay ? 0 : offsetMs(maxMs, tz));
    const walls = expandWall(e.start.wall, rule, untilWall, untilToWall(rule.until, tz, e.start.allDay));
    const ex = new Set(e.exdates);
    for (const w of walls) {
      const ms = e.start.allDay ? w : wallToInstant(w, tz);
      if (ex.has(ms)) continue;
      const o = ovr.get(ms);
      if (o) { ovr.delete(ms); emit(o, ms, o.start.ms, o.start.wall); continue; }
      emit(e, ms, ms, w);
    }
    // Overrides whose original time we didn't generate (e.g. moved into the window from outside it).
    for (const [orig, o] of ovr) emit(o, orig, o.start.ms, o.start.wall);
    overrides.delete(uid);
  }
  // Overrides with no master in the feed.
  for (const ovr of overrides.values()) for (const [orig, o] of ovr) emit(o, orig, o.start.ms, o.start.wall);
  return out;
}
