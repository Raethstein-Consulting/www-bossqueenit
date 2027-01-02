// Book Us: the "find a time" engine. Pure functions, no network, so it is easy to test.
import { zonedTime, weekday, addDays, MIN } from '../booking-lib/time.mjs';

export const MIN_NOTICE_MS = 2 * 60 * MIN; // never suggest anything starting in the next 2 hours
const MAX_SUGGESTIONS = 12;
const PER_DAY = 3;

/** Merge overlapping busy intervals ({start, end} in ms). */
export function mergeBusy(list) {
  const sorted = list.filter((b) => b.end > b.start).sort((a, b) => a.start - b.start);
  const out = [];
  for (const b of sorted) {
    const last = out[out.length - 1];
    if (last && b.start <= last.end) last.end = Math.max(last.end, b.end);
    else out.push({ start: b.start, end: b.end });
  }
  return out;
}

const overlaps = (busy, s, e) => busy.some((b) => b.start < e && b.end > s);

/** Every allowed day as {date, start, end} (ms) in the organizer's time zone. */
export function dayWindows(c) {
  const out = [];
  for (let d = c.dateFrom; d <= c.dateTo; d = addDays(d, 1)) {
    if (!c.days.includes(weekday(d))) continue;
    out.push({ date: d, start: zonedTime(d, c.windowStart, c.timeZone).getTime(), end: zonedTime(d, c.windowEnd, c.timeZone).getTime() });
  }
  return out;
}

/**
 * people: [{ pid, name, busy: [{start,end}], error? }]. A person whose calendar could not be read
 * (error set) is "unknown": they do not block a time, and the result says so.
 * Returns { perfect, partial, windows, unknown, checked }.
 */
export function findTimes(c, people, now = Date.now()) {
  const known = people.filter((p) => !p.error).map((p) => ({ ...p, busy: mergeBusy(p.busy || []) }));
  const unknown = people.filter((p) => p.error).map((p) => ({ pid: p.pid, name: p.name, error: p.error }));
  const dur = c.durationMin * MIN;
  const step = (c.durationMin <= 30 ? 15 : 30) * MIN;
  const earliest = now + MIN_NOTICE_MS;

  const slots = [];
  const windows = []; // stretches where everyone is free, per day
  for (const w of dayWindows(c)) {
    let open = null;
    // Start times line up on the step (e.g. :00 and :30), counted from the window start.
    for (let s = w.start; s + dur <= w.end; s += step) {
      if (s < earliest) continue;
      const e = s + dur;
      const free = known.filter((p) => !overlaps(p.busy, s, e));
      const slot = { date: w.date, start: s, end: e, freeCount: free.length, total: known.length, busy: known.filter((p) => !free.includes(p)).map((p) => p.name) };
      slots.push(slot);
      if (free.length === known.length) {
        if (open && s <= open.end) open.end = e;
        else windows.push((open = { date: w.date, start: s, end: e }));
      }
    }
  }

  const perfect = pick(slots.filter((s) => s.freeCount === s.total), c);
  let partial = [];
  if (known.length > 1 && perfect.length < 3) {
    const best = Math.max(0, ...slots.filter((s) => s.freeCount < s.total).map((s) => s.freeCount));
    if (best > 0) partial = pick(slots.filter((s) => s.freeCount === best), c).slice(0, 6);
  }
  return {
    perfect: perfect.map(strip),
    partial: partial.map(strip),
    windows: windows.map(({ date, start, end }) => ({ date, start, end })),
    unknown,
    checked: known.length,
  };
}

/**
 * Up to PER_DAY options a day, spread out (not three back-to-back half-hours),
 * soonest days first, MAX_SUGGESTIONS in all.
 */
function pick(slots, c) {
  const byDay = new Map();
  for (const s of slots) {
    if (!byDay.has(s.date)) byDay.set(s.date, []);
    byDay.get(s.date).push(s);
  }
  const out = [];
  for (const list of byDay.values()) {
    const chosen = [];
    const gap = Math.max(c.durationMin, 60) * MIN;
    // First choice: the earliest; then ones at least an hour (or one meeting) apart.
    for (const s of list) {
      if (chosen.length >= PER_DAY) break;
      if (chosen.every((x) => Math.abs(x.start - s.start) >= gap)) chosen.push(s);
    }
    out.push(...chosen);
    if (out.length >= MAX_SUGGESTIONS) break;
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

const strip = ({ date, start, end, freeCount, total, busy }) => ({ date, start, end, freeCount, total, busy });

/** Google Calendar "create event" link with the date, time and guests filled in (nothing is sent until Ocean saves it). */
export function calendarLink({ title, start, end, guests = [], details = '' }) {
  const f = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${f(start)}/${f(end)}`, details });
  if (guests.length) q.set('add', guests.join(','));
  return `https://calendar.google.com/calendar/render?${q}`;
}
