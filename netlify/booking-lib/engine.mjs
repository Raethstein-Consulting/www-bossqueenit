// Scheduling engine: decides which start times a client can book on one day.
// Pure logic. Calendar data and drive times are passed in, so it can be tested offline.
//
// Rules (Ocean's requirements):
//  - Bookable weekdays, first meeting no earlier than dayStart, meetings end by lastMeetingEnd.
//  - In person: before the meeting Ocean needs prep + drive (from wherever she was last,
//    or home if it's her first stop) + parking. That whole window must be free.
//  - In person: after the meeting she must still reach her next in-person event in time
//    (drive + parking + prep before it), or, if nothing follows soon, drive home without
//    running into another meeting.
//  - Between stops more than goHomeGapMinutes (90) apart she goes home; the drive home is
//    blocked for online meetings. Closer stops are driven between directly.
//  - Online: the meeting can't overlap a busy event or the travel window before an
//    existing in-person event.
//  - A booking can't destroy the 90-minute focus block before noon. If the day already
//    has no such block, a booking can't make the longest morning gap any shorter.
//  - Task/habit blocks (events marked movable) don't stop a booking. If a booking, or its
//    travel, lands on one, the task moves to the nearest open time the same day, inside
//    the task hours. A time is only offered if every task it pushes out still fits that day.
//    Required tasks are placed first. Focus blocks never move.

import { zonedTime, weekday, MIN } from './time.mjs';

const VIRTUAL = /(https?:\/\/|www\.|zoom|meet\.google|google meet|hangout|teams|webex|gotomeeting|skype|facetime|\b(online|virtual|phone|call|tbd|remote)\b)/i;

/** True when an event location looks like a street address rather than a video link. */
export function isPhysical(location) {
  if (!location) return false;
  const s = location.trim();
  if (s.length < 6) return false;
  return !VIRTUAL.test(s);
}

const norm = (s) => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1];

/** Longest free stretch inside [from, to] given blocked intervals, in minutes. */
export function longestGap(blocked, from, to) {
  const ivs = blocked
    .map(([s, e]) => [Math.max(s, from), Math.min(e, to)])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  let cursor = from;
  let best = 0;
  for (const [s, e] of ivs) {
    if (s > cursor) best = Math.max(best, s - cursor);
    cursor = Math.max(cursor, e);
  }
  best = Math.max(best, to - cursor);
  return best / MIN;
}

/**
 * @param {object} p
 * @param {object} p.cfg            loadConfig() result
 * @param {string} p.date           'YYYY-MM-DD' (local to cfg.timeZone)
 * @param {Array}  p.events         [{start, end, location, title, id?, movable?, required?}] (ms timestamps), busy events only
 * @param {'online'|'inperson'} p.mode
 * @param {number} p.durationMin
 * @param {string} [p.clientAddress] required for in person
 * @param {number} p.now            ms timestamp
 * @param {Function} p.drive        async (fromAddr, toAddr, departMs) => minutes
 * @returns {Promise<Array<{start:number,end:number,travelStart?:number,driveIn?:number,from?:string}>>}
 */
export async function computeSlots(p) {
  const { cfg, date, mode, durationMin, now } = p;
  if (!cfg.workDays.includes(weekday(date)) || (cfg.blockedDates || []).includes(date)) return [];
  if (mode === 'inperson' && !p.clientAddress) throw new Error('clientAddress required for in-person');

  const tz = cfg.timeZone;
  const dayStart = +zonedTime(date, cfg.dayStart, tz);
  const dayEnd = +zonedTime(date, cfg.lastMeetingEnd, tz);
  const focusEnd = +zonedTime(date, cfg.focusWindowEnd, tz);
  const step = cfg.slotStepMinutes * MIN;
  const dur = durationMin * MIN;
  const buf = cfg.bufferMinutes * MIN;
  const home = cfg.homeAddress;

  const focusRe = new RegExp(cfg.focusTitlePattern || 'focus', 'i');
  const all = [...p.events].sort((a, b) => a.start - b.start);
  // Tasks can be moved to make room; everything else is fixed. Focus blocks never move.
  const tasks = all.filter((e) => e.movable && !focusRe.test(e.title || '') && !isPhysical(e.location));
  const events = all.filter((e) => !tasks.includes(e));
  const busy = events.map((e) => [e.start, e.end + buf]);
  const taskIvs = tasks.map((e) => [e.start, e.end]);
  const physical = events.filter((e) => isPhysical(e.location));
  const taskDayStart = +zonedTime(date, cfg.taskDayStart || cfg.dayStart, tz);
  const taskDayEnd = +zonedTime(date, cfg.taskDayEnd || '17:30', tz);

  // Drive-time lookups, cached per (from, to, 30-minute departure bucket).
  const cache = new Map();
  async function driveMin(from, to, departMs) {
    if (norm(from) === norm(to)) return 0;
    const bucket = Math.floor(departMs / (30 * MIN)) * 30 * MIN;
    const key = `${norm(from)}|${norm(to)}|${bucket}`;
    if (!cache.has(key)) cache.set(key, p.drive(from, to, bucket));
    const raw = await cache.get(key);
    return Math.ceil((raw * (1 + cfg.trafficPaddingPct / 100)) / 5) * 5; // round up to 5 min
  }
  // Minutes Ocean needs before arriving at `toAddr` for an event starting at `startMs`.
  async function leadMin(fromAddr, toAddr, startMs) {
    const depart = startMs - (cfg.parkingMinutes + 30) * MIN; // first guess at departure time
    const d = await driveMin(fromAddr, toAddr, depart);
    return { total: cfg.prepMinutes + d + cfg.parkingMinutes, drive: d };
  }
  // With a long enough gap between stops, Ocean goes home in between; otherwise she drives
  // straight from one address to the next.
  const homeGap = (cfg.goHomeGapMinutes ?? 90) * MIN;
  const lastStopBefore = (t) => {
    let last = null;
    for (const e of physical) if (e.end <= t && (!last || e.end >= last.end)) last = e;
    return last;
  };
  const directFrom = (t) => {
    const last = lastStopBefore(t);
    return last && t - last.end <= homeGap ? last : null;
  };
  const lastLocationBefore = (t) => directFrom(t)?.location || home;

  // Travel windows in front of in-person events already on the calendar.
  const leadWindows = new Map(); // event -> [start, end]
  for (const e of physical) {
    const { total } = await leadMin(lastLocationBefore(e.start), e.location, e.start);
    leadWindows.set(e, [e.start - total * MIN, e.start]);
  }
  // Drive home after any in-person stop that isn't followed closely by another one.
  const homeWindows = new Map(); // event -> [start, end]
  for (const e of physical) {
    const next = physical.find((n) => n !== e && n.start >= e.end);
    if (next && next.start - e.end <= homeGap) continue;
    if (norm(e.location) === norm(home)) continue;
    const d = await driveMin(e.location, home, e.end);
    homeWindows.set(e, [e.end, e.end + d * MIN]);
  }
  const allBlocked = [...busy, ...leadWindows.values(), ...homeWindows.values()];
  // Focus blocks already on the calendar (title contains "focus") count as focus time,
  // so they satisfy the 90-minute rule instead of competing with client time.
  const isFocusIv = (iv) => events.some((e) => focusRe.test(e.title || '') && e.start === iv[0] && e.end + buf === iv[1]);
  const focusGap = (blocked) => longestGap(blocked.filter((iv) => !isFocusIv(iv)), dayStart, focusEnd);
  const focusBefore = focusGap([...allBlocked, ...taskIvs]);
  const focusOk = (blocked) => {
    const after = focusGap(blocked);
    return after >= cfg.focusMinutes || after >= focusBefore;
  };

  // Re-place the tasks a booking pushes out. `blocked` is everything else that day once the
  // booking is in (including its travel). Returns the moves, or null if a task won't fit.
  const SNAP = 5 * MIN;
  const firstFree = Math.ceil(Math.max(taskDayStart, now) / SNAP) * SNAP;
  function replan(blocked, occupied) {
    const hit = tasks.filter((e) => occupied.some((w) => overlaps([e.start, e.end], w)));
    const kept = tasks.filter((e) => !hit.includes(e)).map((e) => [e.start, e.end]);
    if (!hit.length) return { moves: [], taskBlocks: kept };
    const taken = [...blocked, ...kept];
    const order = [...hit].sort((a, b) => (b.required ? 1 : 0) - (a.required ? 1 : 0) || a.start - b.start);
    const moves = [];
    for (const e of order) {
      const len = e.end - e.start;
      const options = [];
      for (let s = firstFree; s + len <= taskDayEnd; s += SNAP) options.push(s);
      options.sort((a, b) => Math.abs(a - e.start) - Math.abs(b - e.start) || a - b);
      const at = options.find((s) => !taken.some((b) => overlaps([s, s + len], b)) && focusOk([...taken, [s, s + len]]));
      if (at === undefined) return null;
      taken.push([at, at + len]);
      moves.push({ id: e.id, calId: e.calId, title: e.title, start: e.start, end: e.end, newStart: at, newEnd: at + len, required: !!e.required, description: e.description || '' });
    }
    return { moves, taskBlocks: taken.slice(blocked.length) };
  }

  const earliest = Math.max(dayStart, now + cfg.minNoticeHours * 60 * MIN);
  let t = dayStart + Math.ceil(Math.max(0, earliest - dayStart) / step) * step;
  const slots = [];

  for (; t + dur <= dayEnd; t += step) {
    if (mode === 'online') {
      const iv = [t, t + dur + buf];
      if (allBlocked.some((b) => overlaps(iv, b))) continue;
      const plan = replan([...allBlocked, [t, t + dur]], [iv]);
      if (!plan) continue;
      if (!focusOk([...allBlocked, ...plan.taskBlocks, [t, t + dur]])) continue;
      slots.push({ start: t, end: t + dur, moves: plan.moves });
      continue;
    }

    // In person
    const from = lastLocationBefore(t);
    const inbound = await leadMin(from, p.clientAddress, t);
    const travelStart = t - inbound.total * MIN;
    if (!cfg.travelBeforeDayStart && travelStart < dayStart) continue;
    if (travelStart < now) continue;

    const prev = directFrom(t); // stop she drives straight from (null = from home)
    const nextStop = physical.find((e) => e.start >= t);
    const next = nextStop && nextStop.start - (t + dur) <= homeGap ? nextStop : null; // straight on to
    const blockedHere = [
      ...busy,
      ...[...leadWindows].filter(([e]) => e !== next).map(([, w]) => w),
      ...[...homeWindows].filter(([e]) => e !== prev).map(([, w]) => w),
    ];
    const occupied = [travelStart, t + dur + buf];
    if (blockedHere.some((b) => overlaps(occupied, b))) continue;

    const newWindows = [[travelStart, t + dur]];
    let after;
    if (next) {
      const outbound = await leadMin(p.clientAddress, next.location, next.start);
      const leaveBy = next.start - outbound.total * MIN;
      if (t + dur + buf > leaveBy) continue;
      const w = [leaveBy, next.start];
      if (busy.some((b) => overlaps(w, b))) continue; // e.g. an online call in the way
      newWindows.push(w);
      after = { kind: 'next', start: leaveBy, end: next.start, drive: outbound.drive, title: next.title, location: next.location };
    } else if (norm(p.clientAddress) !== norm(home)) {
      // No stop soon after: drive home. That drive can run past 5pm,
      // but can't overlap another (online) meeting.
      const d = await driveMin(p.clientAddress, home, t + dur);
      const w = [t + dur, t + dur + d * MIN];
      if (busy.some((b) => overlaps(w, b))) continue;
      newWindows.push(w);
      after = { kind: 'home', start: w[0], end: w[1], drive: d };
    }
    const plan = replan([...blockedHere, ...newWindows, [t, t + dur + buf]], [occupied, ...newWindows]);
    if (!plan) continue;
    if (!focusOk([...blockedHere, ...newWindows, ...plan.taskBlocks])) continue;
    slots.push({ start: t, end: t + dur, travelStart, driveIn: inbound.drive, from, after, prev, moves: plan.moves });
  }
  return slots;
}
